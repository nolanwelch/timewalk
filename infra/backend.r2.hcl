# S3-backend settings for the R2 state bucket. Each stack sets its own `key`.
# Init a stack with: tofu init -backend-config=../../backend.r2.hcl
# Credentials come from AWS_ACCESS_KEY_ID / AWS_SECRET_ACCESS_KEY (an R2 API token),
# and the endpoint from AWS_ENDPOINT_URL_S3 (https://<account_id>.r2.cloudflarestorage.com).

bucket = "timewalk-tofu-state"
region = "auto"

use_path_style              = true
use_lockfile                = true
skip_credentials_validation = true
skip_region_validation      = true
skip_requesting_account_id  = true
skip_metadata_api_check     = true
skip_s3_checksum            = true
