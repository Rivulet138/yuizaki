import { describe, expect, it } from 'vitest'
import { renderMarkdown } from './markdown'

describe('chat Markdown code literals', () => {
  it('preserves fenced code syntax, whitespace and line breaks', () => {
    const code = '  const x = "**literal**";\n[example](https://example.com)\n- item\n`inline`\n<script>'
    const html = renderMarkdown('```js\n' + code + '\n```\n**outside**')
    expect(html).toContain(`<code>${code.replace('<script>', '&lt;script&gt;')}\n</code>`)
    expect(html).toContain('<strong>outside</strong>')
    expect(html).not.toContain('<a ')
    expect(html).not.toContain('<li ')
  })

  it('preserves inline code formatting characters and escapes HTML', () => {
    expect(renderMarkdown('`a * b * c [link](https://example.com) <tag>`'))
      .toContain('<code class="md-inline">a * b * c [link](https://example.com) &lt;tag&gt;</code>')
  })

  it('keeps user text independent of internal code placeholders', () => {
    expect(renderMarkdown('\u00000\u0000 `code`')).toContain('\u00000\u0000')
  })

  it('retains safe links and rejects executable protocols', () => {
    expect(renderMarkdown('[safe](https://example.com)')).toContain('rel="noopener noreferrer"')
    expect(renderMarkdown('[bad](javascript:alert)')).not.toContain('<a ')
    expect(renderMarkdown('<img src=x onerror=alert(1)>')).toContain('&lt;img')
  })
})
