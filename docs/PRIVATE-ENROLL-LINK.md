# Private enrolment link
Secret lives only in Coolify env ADMIN_ENROLL_TOKEN (48+ alphanumerics). Never commit or log it.
Rotation: generate a new 48+ alphanumeric secret, update ADMIN_ENROLL_TOKEN in Coolify, redeploy, old link 404s at once, send owner the new link. Rotate immediately on any leak sign.
