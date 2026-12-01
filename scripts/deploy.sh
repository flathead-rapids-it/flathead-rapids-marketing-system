set -e
cd ~/.kiro/crew/workspace/flathead-rapids-marketing
git checkout main && git pull --ff-only
git checkout -b feat/portal-deploy-workflow
cat > .github/workflows/deploy-portal.yml <<'YAML'
name: Deploy Upload Portal
on:
  workflow_dispatch:
    inputs:
      environment:
        required: true
        type: choice
        options: [staging]
permissions:
  id-token: write
  contents: read
jobs:
  deploy:
    runs-on: ubuntu-latest
    environment: ${{ inputs.environment }}
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with:
          node-version: 22
          cache: npm
      - run: npm ci
      - name: Build static site
        working-directory: apps/upload-portal
        env:
          NEXT_OUTPUT: export
          NEXT_PUBLIC_ENTRA_TENANT_ID: ${{ vars.ENTRA_TENANT_ID }}
          NEXT_PUBLIC_ENTRA_CLIENT_ID: ${{ vars.ENTRA_CLIENT_ID }}
          NEXT_PUBLIC_ENTRA_API_SCOPE: ${{ vars.ENTRA_API_SCOPE }}
          NEXT_PUBLIC_INGEST_URL: ${{ vars.INGEST_URL }}
        run: npm run build
      - uses: aws-actions/configure-aws-credentials@v4
        with:
          role-to-assume: ${{ secrets.AWS_DEPLOY_ROLE_ARN }}
          aws-region: us-east-2
      - name: Upload to S3
        run: aws s3 sync apps/upload-portal/out s3://${{ vars.PORTAL_BUCKET }} --delete
      - name: Clear the CloudFront cache
        run: aws cloudfront create-invalidation --distribution-id ${{ vars.PORTAL_DISTRIBUTION_ID }} --paths "/*"
YAML
git add .github/workflows/deploy-portal.yml
git commit -m "ci: add portal deploy workflow"
git push -u origin feat/portal-deploy-workflow
gh pr create --base main --title "ci: add portal deploy workflow" --body "Builds the static portal, uploads it to S3, clears the CloudFront cache."
