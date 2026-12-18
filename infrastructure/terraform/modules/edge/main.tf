# A regional web ACL on the Express load balancer that allows only requests
# carrying CloudFront's secret X-Origin-Verify header (see modules/cdn), so the
# Express URL can't be used directly. The one exception is the content sync:
# requests carrying the sync header may reach POST /internal/content-sync, and
# nothing else. No request, from CloudFront or not, reaches any other
# /internal path. The address allow-list and the rate limit
# are on CloudFront's web ACL: here every request comes from a CloudFront
# address. Express Mode doesn't output its load balancer's ARN, so the
# association finds the load balancer by the AmazonECSManaged tag, unless
# alb_arn is set. Until the association exists the load balancer is public.

resource "aws_wafv2_web_acl" "this" {
  name        = var.name
  description = "Block everything except requests that come through CloudFront."
  scope       = "REGIONAL"

  default_action {
    block {}
  }

  # The content sync's Lambda, which calls the Express URL directly. Its header
  # opens only this one path and method. The path is lower-cased first, as the
  # app's routes ignore case.
  dynamic "rule" {
    # A plain flag: a sensitive value can't decide how many rules there are.
    for_each = var.content_sync_enabled ? [1] : []

    content {
      name     = "content-sync"
      priority = 1

      action {
        allow {}
      }

      statement {
        and_statement {
          statement {
            byte_match_statement {
              search_string         = "POST"
              positional_constraint = "EXACTLY"

              field_to_match {
                method {}
              }

              text_transformation {
                priority = 0
                type     = "NONE"
              }
            }
          }

          statement {
            byte_match_statement {
              search_string         = local.content_sync_path
              positional_constraint = "EXACTLY"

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

          statement {
            byte_match_statement {
              search_string         = var.content_sync_header
              positional_constraint = "EXACTLY"

              field_to_match {
                single_header {
                  name = "x-content-sync"
                }
              }

              text_transformation {
                priority = 0
                type     = "NONE"
              }
            }
          }
        }
      }

      # No sampled requests: they would show the sync header's value.
      visibility_config {
        cloudwatch_metrics_enabled = true
        metric_name                = "${var.name}-content-sync"
        sampled_requests_enabled   = false
      }
    }
  }

  # Every other request for /internal, whichever header it carries.
  rule {
    name     = "block-internal"
    priority = 2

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
      metric_name                = "${var.name}-block-internal"
      sampled_requests_enabled   = false
    }
  }

  rule {
    name     = "from-cloudfront"
    priority = 3

    action {
      allow {}
    }

    statement {
      byte_match_statement {
        search_string         = var.origin_verify_secret
        positional_constraint = "EXACTLY"

        field_to_match {
          single_header {
            name = "x-origin-verify"
          }
        }

        text_transformation {
          priority = 0
          type     = "NONE"
        }
      }
    }

    # No sampled requests: they would show the X-Origin-Verify value.
    visibility_config {
      cloudwatch_metrics_enabled = true
      metric_name                = "${var.name}-from-cloudfront"
      sampled_requests_enabled   = false
    }
  }

  visibility_config {
    cloudwatch_metrics_enabled = true
    metric_name                = var.name
    sampled_requests_enabled   = true
  }

  lifecycle {
    precondition {
      condition     = !var.content_sync_enabled || var.content_sync_header != null
      error_message = "content_sync_header must be set when content_sync_enabled is true."
    }
  }
}

locals {
  content_sync_path = "/internal/content-sync"
}

data "aws_lb" "express" {
  count = var.associate_with_service && var.alb_arn == "" ? 1 : 0

  tags = {
    AmazonECSManaged = "true"
  }
}

locals {
  alb_arn = var.alb_arn != "" ? var.alb_arn : one(data.aws_lb.express[*].arn)
}

resource "aws_wafv2_web_acl_association" "this" {
  count = var.associate_with_service ? 1 : 0

  resource_arn = local.alb_arn
  web_acl_arn  = aws_wafv2_web_acl.this.arn

  # Replacing the association leaves the load balancer without the web ACL
  # until it is recreated, so a plan that would do that fails instead. Any
  # change to the service defers the tag lookup to apply, which forces a
  # replacement, so set alb_arn once the load balancer exists. To remove the
  # association on purpose, take this out first.
  lifecycle {
    prevent_destroy = true
  }
}
