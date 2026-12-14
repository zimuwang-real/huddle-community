// Which links the plan previews in a frame, and the frame address it uses.
import { describe, expect, it } from "vitest";
import { embedFor } from "@/lib/embeds";

const ID = "1AbCdEfGhIjKlMnOpQrStUvWxYz0123456789";

describe("link previews", () => {
  it("frames Google Docs, Sheets, Slides and Drive files by their preview address", () => {
    expect(embedFor(`https://docs.google.com/document/d/${ID}/edit?usp=sharing`))
      .toEqual({ src: `https://docs.google.com/document/d/${ID}/preview`, label: "Google Docs", tall: true });
    expect(embedFor(`https://docs.google.com/spreadsheets/d/${ID}/edit#gid=0`)?.src).toBe(`https://docs.google.com/spreadsheets/d/${ID}/preview`);
    expect(embedFor(`https://docs.google.com/presentation/d/${ID}/edit`)?.label).toBe("Google Slides");
    expect(embedFor(`https://drive.google.com/file/d/${ID}/view?usp=drive_link`)?.src).toBe(`https://drive.google.com/file/d/${ID}/preview`);
    expect(embedFor(`https://drive.google.com/open?id=${ID}`)?.src).toBe(`https://drive.google.com/file/d/${ID}/preview`);
  });

  it("frames YouTube videos without tracking cookies", () => {
    for (const link of ["https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=5", "https://youtu.be/dQw4w9WgXcQ", "https://youtube.com/shorts/dQw4w9WgXcQ"]) {
      expect(embedFor(link)?.src).toBe("https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ");
    }
  });

  it("leaves everything else as a plain link", () => {
    for (const link of [
      "https://example.com/doc", "http://docs.google.com/document/d/" + ID, "https://docs.google.com.evil.test/document/d/" + ID,
      "https://docs.google.com/forms/d/" + ID, `https://drive.google.com/drive/folders/${ID}`, "https://docs.google.com/document/d/a\"b/edit",
      "javascript:alert(1)", "/files/abc", "not a url",
    ]) {
      expect(embedFor(link)).toBeNull();
    }
  });
});
