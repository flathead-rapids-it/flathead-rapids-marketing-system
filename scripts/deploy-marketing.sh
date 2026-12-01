set -e
cd ~/.kiro/crew/workspace/flathead-rapids-marketing
git checkout main && git pull --ff-only
git checkout -b ci/deploy-both-portals
cat > .github/workflows/deploy-portal.yml <<'YAML'
name: Deploy Portal
on:
  workflow_dispatch:
    inputs:
      portal:
        required: true
        type: choice
        options: [upload, marketing]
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
    env:
      APP_DIR: apps/${{ inputs.portal }}-portal
      BUCKET: ${{ inputs.portal == 'marketing' && vars.MARKETING_PORTAL_BUCKET || vars.PORTAL_BUCKET }}
      DIST_ID: ${{ inputs.portal == 'marketing' && vars.MARKETING_PORTAL_DISTRIBUTION_ID || vars.PORTAL_DISTRIBUTION_ID }}
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with:
          node-version: 22
          cache: npm
      - run: npm ci
      - name: Build static site
        working-directory: ${{ env.APP_DIR }}
        env:
          NEXT_OUTPUT: export
          NEXT_PUBLIC_ENTRA_TENANT_ID: ${{ vars.ENTRA_TENANT_ID }}
          NEXT_PUBLIC_ENTRA_CLIENT_ID: ${{ vars.ENTRA_CLIENT_ID }}
          NEXT_PUBLIC_ENTRA_API_SCOPE: ${{ vars.ENTRA_API_SCOPE }}
          NEXT_PUBLIC_INGEST_URL: ${{ vars.INGEST_URL }}
          NEXT_PUBLIC_API_URL: ${{ vars.API_URL }}
        run: npm run build
      - uses: aws-actions/configure-aws-credentials@v4
        with:
          role-to-assume: ${{ secrets.AWS_DEPLOY_ROLE_ARN }}
          aws-region: us-east-2
      - name: Upload to S3
        run: aws s3 sync "$APP_DIR/out" "s3://$BUCKET" --delete
      - name: Clear the CloudFront cache
        run: aws cloudfront create-invalidation --distribution-id "$DIST_ID" --paths "/*"
YAML
git add .github/workflows/deploy-portal.yml
git commit -m "ci: deploy either portal"
git push -u origin ci/deploy-both-portals
gh pr create --base main --title "ci: deploy either portal" --body "Adds a portal input: upload or marketing."
