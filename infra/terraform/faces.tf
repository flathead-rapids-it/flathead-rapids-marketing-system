# Library face IDs (Asset Studio, services/06-asset-studio/src/faces.ts).
# One Rekognition collection holds the face fingerprints of Library photos. No names are stored anywhere.
# Photos of children: the collection is private to this account, and deleting a face (or a photo) removes it from here.

resource "aws_rekognition_collection" "faces" {
  collection_id = "${local.name}-library-faces"

  # A plan that replaces or destroys this would delete every face vector of the Library's children. Remove this block
  # only on purpose, together with the data it holds.
  lifecycle {
    prevent_destroy = true
  }
}

data "aws_iam_policy_document" "studio_faces" {
  # Rekognition: only this collection.
  statement {
    actions   = ["rekognition:IndexFaces", "rekognition:SearchFaces", "rekognition:DeleteFaces"]
    resources = [aws_rekognition_collection.faces.arn]
  }
  # Studio queues a scan for each new photo (face-scan.tf).
  statement {
    actions   = ["sqs:SendMessage"]
    resources = [aws_sqs_queue.face_scan.arn]
  }
  # Face pictures (128 px crops) live under faces/ in the library bucket. Reads are covered by the role's library read.
  statement {
    actions   = ["s3:PutObject", "s3:DeleteObject", "s3:DeleteObjectVersion"] # versions: the bucket is versioned, a plain delete leaves the old picture for 30 days
    resources = ["${aws_s3_bucket.this["library"].arn}/faces/*"]
  }
  statement {
    actions   = ["s3:ListBucketVersions"]
    resources = [aws_s3_bucket.this["library"].arn]
    condition {
      test     = "StringLike"
      variable = "s3:prefix"
      values   = ["faces/*"]
    }
  }
}

resource "aws_iam_role_policy" "studio_faces" {
  name   = "faces"
  role   = aws_iam_role.api["studio"].id
  policy = data.aws_iam_policy_document.studio_faces.json
}
