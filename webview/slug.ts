/** GitHub-style heading anchor. Shared by the editor and the PDF export. */
export function slugify(text: string): string {
  return text
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s_-]/gu, '')
    .replace(/\s/g, '-');
}

/** Anchors for headings in document order; a repeated heading gets `-1`, `-2` and so on, as on GitHub. */
export function headingIds(texts: string[]): string[] {
  const used = new Map<string, number>();
  return texts.map((text) => {
    const slug = slugify(text);
    const count = used.get(slug) ?? 0;
    used.set(slug, count + 1);
    return count ? `${slug}-${count}` : slug;
  });
}
