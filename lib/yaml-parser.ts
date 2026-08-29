export function extractFrontmatterField(textContent: string, field: string): string[] | null {
  if (!textContent.startsWith('---\n') && !textContent.startsWith('---\r\n')) return null;
  const endIdx = textContent.indexOf('\n---', 3);
  if (endIdx === -1) return null;
  const fm = textContent.slice(4, endIdx);
  
  const lines = fm.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (line.startsWith(`${field}:`)) {
      const rest = line.substring(field.length + 1).trim();
      if (rest.startsWith('[')) {
        const inner = rest.substring(1, rest.indexOf(']'));
        return inner.split(',').map(s => s.trim().replace(/^['"]|['"]$/g, ''));
      } else if (rest.length > 0) {
        return [rest.replace(/^['"]|['"]$/g, '')];
      } else {
        const values: string[] = [];
        let j = i + 1;
        while (j < lines.length) {
          const nextLine = lines[j];
          if (!nextLine.startsWith(' ') && nextLine.trim() !== '') break;
          const match = nextLine.match(/^\s*-\s+(.+)$/);
          if (match) {
            values.push(match[1].trim().replace(/^['"]|['"]$/g, ''));
          }
          j++;
        }
        return values;
      }
    }
  }
  return null;
}
