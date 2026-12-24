# Student YouTube lesson player

WebinarJam-style custom player for every student YouTube lesson (existing
and future imports alike — detection is by `youtube_video_id` or a YouTube
`content_url` on a video/embed lesson, so the import flow is unchanged).

## How the video id is protected

- The lesson page strips `youtube_video_id` and YouTube `content_url` from
  every lesson sent to the browser (current lesson, outline modules, and
  the continuity snapshot). The id never appears in HTML/RSC source.
- The cover thumbnail is proxied from
  `GET /api/student/lessons/[lessonId]/thumbnail` so no `i.ytimg.com` URL
  (which contains the id) reaches the page.
- The player is lazy: the IFrame API and the id load only on play, from
  `GET /api/student/lessons/[lessonId]/video`. That endpoint requires a
  signed-in student with a real enrolment in the course (admin preview and
  admin impersonation of an enrolled student also work). Free-preview
  status alone does not release the id. Locked, drip-scheduled and
  coming-soon lessons are refused with the same rules as the lesson page.
- The public `/learn` library, promo videos and sales pages are unchanged:
  they are public, creator-credited content, not enrolled lessons.

## Player behaviour

- `youtube-nocookie` IFrame API with `controls=0`, `rel=0`, `disablekb=1`,
  `iv_load_policy=3`, `playsinline=1`, `fs=0`, `modestbranding=1`,
  `enablejsapi=1`, and `origin` set to the hosting origin
  (`https://digitalskillx.com` in production).
- Transparent click layer over the iframe: tap play/pause, double-tap left
  or right third for -/+10s. Right-click, long-press, text selection and
  drag are blocked (`-webkit-touch-callout: none` included).
- Own cover (thumbnail, title, big play), pause screen, and end screen
  0.5s before the end: next-lesson title, 5s countdown to auto-next
  (`?autoplay=1`), plus Watch again / Cancel.
- 16:9 full width, never cropped (YouTube letterboxes inside the iframe
  in fullscreen). Own controls hide after 3s while playing: play/pause,
  progress with buffered + drag seek, time, volume/mute, speed
  0.75x–2x, captions when the video has tracks, fullscreen on
  desktop/Android, and fill-screen (with rotate hint) on iPhone.
- Keyboard: space play/pause, left/right arrows -/+10s, up/down volume,
  `F` fullscreen, `M` mute.
- Resume position saves to `lesson_progress.position_seconds`
  (migration `0073`, applied automatically on start; the code degrades to
  percentage-only before it runs) every 10s, on pause and on page hide, so
  it follows the student across devices. The lesson is marked complete at
  90% watched; completion side effects fire once, on the transition.
  Lesson lists already show the completion tick and duration.

## Known limits

- A determined enrolled student can still extract the id from network
  traffic once playing — this stops casual sharing and page-source
  scraping, it is not DRM.
- If iPhone blocks autoplay after the async id fetch, the player lands on
  the pause screen and one tap resumes.
- The volume slider is hidden on small phones (mute remains); hardware
  buttons control volume there.
