# Done-For-You Sales Vault: Drive download buttons + admin check

## What the code does (display only, no data change)

Raw Google Drive / Google Docs URLs pasted into any lesson's text
content or notes now render for students as a download button
labelled `Download: <file name or lesson title>` instead of raw URL
text (`lib/lesson-notes.ts`, `components/student/lesson-player.tsx`).
Drive file links become direct downloads
(`drive.google.com/uc?export=download&id=...`); Docs/Sheets/Slides
export as PDF/XLSX/PPTX; folder links keep their URL behind the
button. Every other URL stays a normal clickable link. Stored lesson
content is untouched, so no student loses access.

## Admin/data check still needed (browser/admin, not code)

In the Done-For-You Sales Vault course, lessons **03, 06, 08, 09 and
10** contain raw Drive URL text in the lesson content. For each of
those five lessons, in Admin > Courses > Done-For-You Sales Vault:

1. Open the lesson and note its exact title and every
   `drive.google.com/...` or `docs.google.com/...` URL in the text.
2. Open each URL signed out / in a private window and confirm the
   file sharing is **Anyone with the link** (viewer). A button cannot
   fix a restricted file: students would hit a request-access page.
3. Confirm the file behind each link is the file that lesson
   promises (name/content matches the lesson title).
4. Optionally replace the raw URL in the lesson text with a named
   link (e.g. the file name) so the button label is exact; the code
   already derives the label from surrounding text or the lesson
   title when this is not done.

Exact lesson titles/URLs live only in the production database, not
in this repo, so they must be read from admin when doing the check.
