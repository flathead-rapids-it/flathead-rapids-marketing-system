# Maintenance mode ("under construction")

Each site (Upload, Marketing) reads `/maintenance.json` from its own S3 bucket when a page loads.
If the file says `{"on": true}`, visitors see a friendly "Under construction" page with your message and optional ETA.
A signed-in **admin** sees the normal site with a yellow banner, so they can test.
No file, a broken file, or `"on": false` means the site is open (fails open on purpose).
No code deploy, no servers. Cost: one tiny S3 object per site.

## Turn it on or off

GitHub: Actions, **Maintenance mode**, Run workflow. Pick the site (`upload`, `marketing`, `both`), state (`on`/`off`), optional message and ETA.

From a terminal with AWS access to the portal account:

```
scripts/maintenance.sh marketing on "We are updating the site." "Back around 3:30 PM Mountain"
scripts/maintenance.sh both off
```

(Needs `PORTAL_BUCKET`, `PORTAL_DISTRIBUTION_ID`, `MARKETING_PORTAL_BUCKET`, `MARKETING_PORTAL_DISTRIBUTION_ID` in the environment.)

## Around a risky deploy

1. Run **Deploy Portal** by hand with **maintenance** ticked. It turns the page on before the upload and off after, even if the deploy fails.
2. Or do it by hand: Maintenance mode `on`, deploy, check the site as an admin, Maintenance mode `off`.

## Notes

- Deploy Portal syncs with `--exclude maintenance.json`, so a normal deploy never deletes or resets the switch.
- Visitors may see the change up to a few seconds late (the file is sent with no-store and the script clears CloudFront for it).
- The page only hides the front end. APIs stay up; this is not a security control.
- Upload site: admins sign in with "Team member? Sign in with Microsoft" on the maintenance page.
