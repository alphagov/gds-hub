# CloudFront in front of the Express load balancer, on its default
# *.cloudfront.net domain. The address allow-list and the rate limit live in a
# CLOUDFRONT-scope web ACL here, because once CloudFront is in front the
# regional web ACL only sees CloudFront's addresses. CloudFront adds a secret
# X-Origin-Verify header to every origin request, and the regional web ACL
# (modules/edge) blocks any request without it, so the Express URL can't be
# used directly.
#
# Pages aren't cached: each one carries a per-request CSP nonce, and /edit/*,
# preview and /search must never be cached. Only /assets/* and the content
# images under /content-assets/* are cached. /internal/* is never served.

resource "random_password" "origin_verify" {
  length  = 48
  special = false
}

# CLOUDFRONT-scope WAF resources must be created in us-east-1.
resource "aws_wafv2_ip_set" "allowed" {
  provider = aws.us_east_1

  name               = "${var.name}-allowed"
  description        = "Address ranges allowed to reach the GDS Hub."
  scope              = "CLOUDFRONT"
  ip_address_version = "IPV4"
  addresses          = var.allowed_cidrs
}

resource "aws_wafv2_web_acl" "this" {
  provider = aws.us_east_1

  name        = "${var.name}-cdn"
  description = "Block everything except the allowed address ranges."
  scope       = "CLOUDFRONT"

  default_action {
    block {}
  }

  # The app's /internal routes are only for calls made inside AWS (the content
  # sync), never for viewers. Lower-cased first, as the app's routes ignore case.
  rule {
    name     = "block-internal"
    priority = 0

    action {
      block {}
    }

    statement {
      byte_match_statement {
        search_string         = "/internal"
        positional_constraint = "STARTS_WITH"

        field_to_match {
          uri_path {}
        }

        text_transformation {
          priority = 0
          type     = "URL_DECODE"
        }

        text_transformation {
          priority = 1
          type     = "NORMALIZE_PATH"
        }

        text_transformation {
          priority = 2
          type     = "LOWERCASE"
        }
      }
    }

    visibility_config {
      cloudwatch_metrics_enabled = true
      metric_name                = "${var.name}-cdn-block-internal"
      sampled_requests_enabled   = true
    }
  }

  rule {
    name     = "rate-limit"
    priority = 1

    action {
      block {}
    }

    statement {
      rate_based_statement {
        limit              = var.rate_limit
        aggregate_key_type = "IP"
      }
    }

    visibility_config {
      cloudwatch_metrics_enabled = true
      metric_name                = "${var.name}-cdn-rate-limit"
      sampled_requests_enabled   = true
    }
  }

  rule {
    name     = "allow-listed-addresses"
    priority = 2

    action {
      allow {}
    }

    statement {
      ip_set_reference_statement {
        arn = aws_wafv2_ip_set.allowed.arn
      }
    }

    visibility_config {
      cloudwatch_metrics_enabled = true
      metric_name                = "${var.name}-cdn-allowed"
      sampled_requests_enabled   = true
    }
  }

  visibility_config {
    cloudwatch_metrics_enabled = true
    metric_name                = "${var.name}-cdn"
    sampled_requests_enabled   = true
  }
}

data "aws_cloudfront_cache_policy" "disabled" {
  name = "Managed-CachingDisabled"
}

data "aws_cloudfront_cache_policy" "optimized" {
  name = "Managed-CachingOptimized"
}

# Forwards the viewer's headers, cookies and query strings, but not Host: the
# Express load balancer routes on Host, so it must get its own name.
data "aws_cloudfront_origin_request_policy" "all_viewer_except_host" {
  name = "Managed-AllViewerExceptHostHeader"
}

locals {
  origin_id                = "express"
  content_assets_origin_id = "content-assets"

  # The Express endpoint may be given with a scheme or a trailing slash.
  origin_domain = trimsuffix(replace(coalesce(var.origin_domain, "-"), "/^https?:\\/\\//", ""), "/")
}

# Content images, copied by the app into a private bucket that only this
# distribution can read. These responses don't come from the app, so they get
# their own headers: never sniffed, never run, never framed.
resource "aws_cloudfront_origin_access_control" "content_assets" {
  count = var.serve_content_assets ? 1 : 0

  name                              = "${var.name}-content-assets"
  description                       = "The content images bucket."
  origin_access_control_origin_type = "s3"
  signing_behavior                  = "always"
  signing_protocol                  = "sigv4"
}

resource "aws_cloudfront_response_headers_policy" "content_assets" {
  count = var.serve_content_assets ? 1 : 0

  name    = "${var.name}-content-assets"
  comment = "Headers for content images, which don't come from the app."

  security_headers_config {
    content_type_options {
      override = true
    }

    content_security_policy {
      content_security_policy = "default-src 'none'; sandbox; frame-ancestors 'none'"
      override                = true
    }

    frame_options {
      frame_option = "DENY"
      override     = true
    }

    referrer_policy {
      referrer_policy = "no-referrer"
      override        = true
    }

    strict_transport_security {
      access_control_max_age_sec = 31536000
      override                   = true
    }
  }

  custom_headers_config {
    items {
      header   = "Cross-Origin-Resource-Policy"
      value    = "same-origin"
      override = true
    }
  }
}

resource "aws_cloudfront_distribution" "this" {
  count = var.create_distribution ? 1 : 0

  enabled      = true
  comment      = var.name
  price_class  = var.price_class
  http_version = "http2and3"
  web_acl_id   = aws_wafv2_web_acl.this.arn

  # The allow-list is IPv4 only, so IPv6 viewers would always be blocked.
  is_ipv6_enabled = false

  origin {
    origin_id   = local.origin_id
    domain_name = local.origin_domain

    custom_origin_config {
      http_port              = 80
      https_port             = 443
      origin_protocol_policy = "https-only"
      origin_ssl_protocols   = ["TLSv1.2"]
    }

    custom_header {
      name  = "X-Origin-Verify"
      value = random_password.origin_verify.result
    }
  }

  dynamic "origin" {
    for_each = var.serve_content_assets ? [1] : []

    content {
      origin_id                = local.content_assets_origin_id
      domain_name              = var.content_assets_bucket_domain
      origin_access_control_id = aws_cloudfront_origin_access_control.content_assets[0].id
    }
  }

  default_cache_behavior {
    target_origin_id         = local.origin_id
    viewer_protocol_policy   = "redirect-to-https"
    allowed_methods          = ["GET", "HEAD", "OPTIONS", "PUT", "POST", "PATCH", "DELETE"]
    cached_methods           = ["GET", "HEAD"]
    cache_policy_id          = data.aws_cloudfront_cache_policy.disabled.id
    origin_request_policy_id = data.aws_cloudfront_origin_request_policy.all_viewer_except_host.id
    compress                 = true
  }

  ordered_cache_behavior {
    path_pattern           = "/assets/*"
    target_origin_id       = local.origin_id
    viewer_protocol_policy = "redirect-to-https"
    allowed_methods        = ["GET", "HEAD"]
    cached_methods         = ["GET", "HEAD"]
    cache_policy_id        = data.aws_cloudfront_cache_policy.optimized.id
    compress               = true
  }

  dynamic "ordered_cache_behavior" {
    for_each = var.serve_content_assets ? [1] : []

    content {
      path_pattern               = "/content-assets/*"
      target_origin_id           = local.content_assets_origin_id
      viewer_protocol_policy     = "redirect-to-https"
      allowed_methods            = ["GET", "HEAD"]
      cached_methods             = ["GET", "HEAD"]
      cache_policy_id            = data.aws_cloudfront_cache_policy.optimized.id
      response_headers_policy_id = aws_cloudfront_response_headers_policy.content_assets[0].id
      compress                   = true
    }
  }

  restrictions {
    geo_restriction {
      restriction_type = "none"
    }
  }

  viewer_certificate {
    cloudfront_default_certificate = true
  }

  lifecycle {
    precondition {
      condition     = var.origin_domain != null && var.origin_domain != ""
      error_message = "origin_domain must be set to the Express endpoint when create_distribution is true."
    }

    precondition {
      condition     = !var.serve_content_assets || var.content_assets_bucket_domain != null
      error_message = "content_assets_bucket_domain must be set when serve_content_assets is true."
    }
  }
}
