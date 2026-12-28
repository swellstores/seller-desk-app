// Sellers write descriptions as plain text: blank lines make paragraphs, "- " makes a list, **bold** is bold. The store
// keeps HTML made here, so nothing a seller types can reach a shopper's page as markup.
const escape = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const inline = (s: string) => escape(s).replace(/\*\*(?=\S)([^*]+?)(?<=\S)\*\*/g, '<strong>$1</strong>');

export function textToHtml(text: string): string {
  return text.replace(/\r\n?/g, '\n').split(/\n{2,}/).map((b) => b.trim()).filter(Boolean).map((block) => {
    const out: string[] = [];
    let list: string[] = [];
    let para: string[] = [];
    const flush = () => {
      if (para.length) out.push(`<p>${para.map(inline).join('<br>')}</p>`);
      if (list.length) out.push(`<ul>${list.map((l) => `<li>${inline(l)}</li>`).join('')}</ul>`);
      para = [];
      list = [];
    };
    for (const line of block.split('\n').map((l) => l.trim()).filter(Boolean)) {
      const item = /^[-*•]\s+(.*)$/.exec(line);
      if (item) {
        if (para.length) flush();
        list.push(item[1]!);
      } else {
        if (list.length) flush();
        para.push(line);
      }
    }
    flush();
    return out.join('');
  }).join('');
}

// Bold words between stars, a line at a time, with the spaces around them left outside: "**Care: **" would show its stars
const stars = (s: string) => s.split('\n').map((l) => l.replace(/^(\s*)(.*?)(\s*)$/, (_, before: string, words: string, after: string) => (words ? `${before}**${words}**${after}` : l))).join('\n');

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
export function htmlToText(html: unknown): string {
  if (typeof html !== 'string') return '';
  return html
    .replace(/<(script|style)[\s\S]*?<\/\1>/gi, '')
    .replace(/\s+/g, ' ')
    .replace(/<br\s*\/?>\s*/gi, '\n')
    .replace(/<li[^>]*>\s*/gi, '- ').replace(/\s*<\/li>\s*/gi, '\n')
    .replace(/<(strong|b)(\s[^>]*)?>/gi, '\u0001').replace(/<\/(strong|b)>/gi, '\u0002')
    .replace(/\s*<\/(p|div|h[1-6]|ul|ol|blockquote)>\s*/gi, '\n\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&(#x?[0-9a-f]+|\w+);/gi, (m, e: string) => (e[0] === '#' ? String.fromCodePoint(Math.min(0x10ffff, parseInt(e[1] === 'x' ? e.slice(2) : e.slice(1), e[1] === 'x' ? 16 : 10) || 32)) : ENTITIES[e.toLowerCase()] ?? m))
    .replace(/\u0001([^\u0001\u0002]*)\u0002/g, (_, s: string) => stars(s)).replace(/[\u0001\u0002]/g, '')
    .replace(/\*\*\*\*/g, '').replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
}
