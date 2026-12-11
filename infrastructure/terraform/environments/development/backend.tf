# The bucket and region are not committed. Pass them to terraform init from the
# git-ignored backend.hcl (see backend.hcl.example):
#
#   terraform init -backend-config=backend.hcl
terraform {
  backend "s3" {
    key          = "environments/development/terraform.tfstate"
    use_lockfile = true
    encrypt      = true
  }
}
