#!/usr/bin/env node
/**
 * Lesson notes on video lessons, offline.
 * Covers panel show/hide rules, linkify, and wiring contracts for the
 * student lesson view and the admin label.
 */
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "../..");
const read = (rel) => readFile(join(root, rel), "utf8");

let passed = 0;
async function test(name, fn) {
  try {
    await fn();
    passed += 1;
    console.log(`ok  ${name}`);
  } catch (err) {
    console.error(`FAIL ${name}`);
    console.log(`::error::test-lesson-notes ${name}: ${String(err?.message ?? err).slice(0, 400)}`);
    console.error(err);
    process.exitCode = 1;
  }
}

const {
  hasLessonNotes,
  shouldShowLessonNotesPanel,
  linkifyLessonNotes,
  isGoogleDriveUrl,
  googleDriveDownloadHref,
  renderLessonTextHtml,
} = await import("@/lib/lesson-notes");

await test("video lesson with text shows the notes panel", () => {
  assert.equal(shouldShowLessonNotesPanel("video", "Use code ABC123"), true);
});

await test("audio, embed, pdf, slides and download lessons with text show the panel", () => {
  for (const type of ["audio", "embed", "pdf", "slides", "download"]) {
    assert.equal(shouldShowLessonNotesPanel(type, "Read this"), true, type);
  }
});

await test("empty or whitespace text shows no panel on any type", () => {
  for (const type of ["video", "audio", "embed", "text"]) {
    assert.equal(shouldShowLessonNotesPanel(type, ""), false, type);
    assert.equal(shouldShowLessonNotesPanel(type, "   \n  "), false, type);
    assert.equal(shouldShowLessonNotesPanel(type, null), false, type);
    assert.equal(shouldShowLessonNotesPanel(type, undefined), false, type);
  }
  assert.equal(hasLessonNotes(" x "), true);
});

await test("text lesson keeps existing rendering, no duplicate panel", () => {
  assert.equal(shouldShowLessonNotesPanel("text", "<p>Body</p>"), false);
});

await test("linkify makes URLs and emails clickable, keeps line breaks", () => {
  const segments = linkifyLessonNotes(
    "Code: ABC123\nRedeem at https://example.com/redeem.\nHelp: support@example.com or www.example.com/help",
  );
  const links = segments.filter((s) => s.type === "link");
  assert.deepEqual(
    links.map((l) => l.href),
    ["https://example.com/redeem", "mailto:support@example.com", "https://www.example.com/help"],
  );
  const joined = segments.map((s) => s.value).join("");
  assert.equal(
    joined,
    "Code: ABC123\nRedeem at https://example.com/redeem.\nHelp: support@example.com or www.example.com/help",
  );
});

await test("linkify leaves plain code lines untouched and selectable", () => {
  const segments = linkifyLessonNotes("Your code is ABC-123-XYZ");
  assert.deepEqual(segments, [{ type: "text", value: "Your code is ABC-123-XYZ" }]);
});

await test("student lesson view wires panel below content with heading", async () => {
  const player = await read("components/student/lesson-player.tsx");
  assert.match(player, /shouldShowLessonNotesPanel\(lesson\.lesson_type, lesson\.content_text\)/);
  assert.match(player, /Lesson notes/);
  assert.match(player, /whitespace-pre-wrap/);
  // Panel sits after LessonContent and before the header/actions block.
  const contentIdx = player.indexOf("<LessonContent");
  const panelIdx = player.indexOf("<LessonNotesPanel");
  const headerIdx = player.indexOf("Lesson {lessonIndex}");
  assert.ok(contentIdx < panelIdx && panelIdx < headerIdx);
  // Text lesson rendering goes through the Drive-button transform.
  assert.match(player, /renderLessonTextHtml\(lesson\.content_text/);
  assert.match(player, /segment\.type === "download"/);
});

await test("raw Drive URL in notes becomes a labelled download button segment", () => {
  const segments = linkifyLessonNotes(
    "Sales Page Template: https://drive.google.com/file/d/1AbC_dEf-123/view?usp=sharing\nWatch https://example.com/video first",
    { lessonTitle: "03 Sales Page Templates" },
  );
  const downloads = segments.filter((s) => s.type === "download");
  assert.equal(downloads.length, 1);
  assert.equal(downloads[0].label, "Download: Sales Page Template");
  assert.equal(
    downloads[0].href,
    "https://drive.google.com/uc?export=download&id=1AbC_dEf-123",
  );
  // Other URLs stay plain clickable links.
  const links = segments.filter((s) => s.type === "link");
  assert.deepEqual(links.map((l) => l.href), ["https://example.com/video"]);
});

await test("Drive URL with no file name falls back to the lesson title", () => {
  const segments = linkifyLessonNotes(
    "https://drive.google.com/open?id=XYZ789",
    { lessonTitle: "06 Winning Ad Examples" },
  );
  assert.equal(segments[0].type, "download");
  assert.equal(segments[0].label, "Download: 06 Winning Ad Examples");
  assert.equal(segments[0].href, "https://drive.google.com/uc?export=download&id=XYZ789");
});

await test("Docs/Sheets/Slides URLs export as downloads, folders keep href", () => {
  assert.equal(isGoogleDriveUrl("https://docs.google.com/document/d/Doc1/edit"), true);
  assert.equal(isGoogleDriveUrl("https://example.com/document/d/Doc1"), false);
  assert.equal(
    googleDriveDownloadHref("https://docs.google.com/document/d/Doc1/edit?usp=sharing"),
    "https://docs.google.com/document/d/Doc1/export?format=pdf",
  );
  assert.equal(
    googleDriveDownloadHref("https://docs.google.com/spreadsheets/d/Sheet1/edit"),
    "https://docs.google.com/spreadsheets/d/Sheet1/export?format=xlsx",
  );
  assert.equal(
    googleDriveDownloadHref("https://drive.google.com/drive/folders/Folder1?usp=sharing"),
    "https://drive.google.com/drive/folders/Folder1?usp=sharing",
  );
});

await test("text lesson HTML: raw Drive URL and Drive anchor become buttons, no raw URL text", () => {
  const html = renderLessonTextHtml(
    '<p>Ad Copy Swipe File: https://drive.google.com/file/d/FileA/view?usp=sharing</p>' +
      '<p><a href="https://docs.google.com/document/d/DocB/edit">Landing Page Copy Doc</a></p>' +
      '<p>See <a href="https://example.com/help">the help page</a> or https://example.com/plain</p>',
    { lessonTitle: "08 Ad Copy Templates" },
  );
  assert.ok(html.includes("Download: Ad Copy Swipe File"), html);
  assert.ok(html.includes("Download: Landing Page Copy Doc"), html);
  assert.ok(html.includes("uc?export=download&amp;id=FileA"), html);
  assert.ok(html.includes("export?format=pdf"), html);
  // No raw Drive/Docs URL is visible as text (hrefs may carry the id).
  const visibleText = html.replace(/<[^>]+>/g, " ");
  assert.ok(!/drive\.google\.com|docs\.google\.com/.test(visibleText), visibleText);
  // Other links/markup untouched.
  assert.ok(html.includes('<a href="https://example.com/help">the help page</a>'), html);
  assert.ok(html.includes("https://example.com/plain"), html);
});

await test("plain text lesson body keeps line breaks around the button", () => {
  const html = renderLessonTextHtml(
    "Hot Products List\nhttps://drive.google.com/file/d/FileC/view\nUse it this week.",
    { lessonTitle: "10 Hot Products" },
  );
  assert.ok(html.includes("Download: 10 Hot Products"), html);
  assert.ok(html.includes("<br />"), html);
  assert.ok(!html.replace(/<[^>]+>/g, " ").includes("drive.google.com"), html);
});

await test("admin label renamed, save field unchanged", async () => {
  const editor = await read("components/admin/course-editor.tsx");
  assert.match(editor, /Text content \(shows below the video for students\)/);
  assert.doesNotMatch(editor, /Text content \(for text lessons\)/);
  assert.match(editor, /name="content_text"/);
  // Lesson description is editable in admin (shows under the lesson title).
  assert.match(editor, /Description \(shows under the lesson title\)/);
  assert.match(editor, /name="description"/);
});

console.log(`\n${passed} passed`);
if (process.exitCode) process.exit(process.exitCode);
