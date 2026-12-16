import { useState } from 'react';
import { jsonLines, jsonText } from './json';

/** Data exactly as it was received: indented, coloured by kind, and copyable. */
export function JsonView({ title, value }: { title: string; value: unknown }) {
  const [copied, setCopied] = useState<boolean>();
  const copy = async () => {
    try { await navigator.clipboard.writeText(jsonText(value)); setCopied(true); } catch { setCopied(copyOldWay(jsonText(value))); }
    setTimeout(() => setCopied(undefined), 2000);
  };
  return <details className="n-json" open>
    <summary>{title}</summary>
    <div className="n-json-box">
      <button className="n-text" onClick={() => void copy()}>{copied === undefined ? 'Kopyala' : copied ? 'Kopyalandı' : 'Kopyalanamadı'}</button>
      <code tabIndex={0} aria-label={title}>{jsonLines(value).map((line, i) => <span key={i} style={{ paddingLeft: `${line.depth * 14 + 14}px` }}>
        {line.parts.map((part, j) => <span key={j} className={`j-${part.kind}`}>{part.text}</span>)}
      </span>)}</code>
    </div>
  </details>;
}

/** Teams may not let a tab use the clipboard directly. */
function copyOldWay(text: string) {
  const box = document.createElement('textarea');
  box.value = text;
  document.body.append(box);
  box.select();
  const done = document.execCommand('copy');
  box.remove();
  return done;
}
