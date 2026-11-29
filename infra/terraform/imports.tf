# The staging DSQL cluster was made by hand (AWS CLI) during the database trial.
# This brings it under Terraform on the first apply. Safe to keep: once the
# cluster is in state, Terraform skips it.
import {
  to = aws_dsql_cluster.main
  id = "fzuirsh3m6z5mnxqctjzndnpey"
}
