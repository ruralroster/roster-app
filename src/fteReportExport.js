// Export the FTE allocation report (FteAllocationReport.jsx) as a document,
// with no extra library:
// - Word: a .doc file that Word opens and can edit. It's a web page with
//   the charts as pictures, packed in one file (MHTML), the way Word saves
//   "Single File Web Page". Text and table are editable; the charts are
//   pictures (re-run the report to change the numbers).
// - PDF: the report opened in a new window and the browser's print dialog,
//   where "Save as PDF" makes the file.

export const escapeHtml = (t) => String(t ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// An <svg> element in the page -> PNG as base64 (no data: prefix), drawn at
// `scale` for sharpness.
export function svgToPngBase64(svg, scale = 2) {
  return new Promise((resolve, reject) => {
    const width = Number(svg.getAttribute('width')) || svg.clientWidth || 400;
    const height = Number(svg.getAttribute('height')) || svg.clientHeight || 240;
    const source = new XMLSerializer().serializeToString(svg);
    const img = new Image();
    img.onload = () => {
      const canvas = document.createElement('canvas');
      canvas.width = width * scale;
      canvas.height = height * scale;
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
      resolve({ base64: canvas.toDataURL('image/png').split(',')[1], width, height });
    };
    img.onerror = () => reject(new Error('Could not draw the chart'));
    img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(source)}`;
  });
}

const BASE = 'file:///C:/fte-report/';

// title, subtitle: text; summary: [string]; charts: [{ caption, base64,
// width, height }]; table: { head: [[{ text, colSpan, rowSpan }]], body:
// [[string]], boldRows: Set(index) }; note: text. Returns the .doc text.
export function buildWordDocument({ title, subtitle, summary = [], charts = [], table, note }) {
  const cellStyle = 'border:1px solid #999;padding:3pt 5pt;font-size:9pt;';
  const head = (table?.head || []).map(row => `<tr>${row.map(c => `<th${c.colSpan ? ` colspan="${c.colSpan}"` : ''}${c.rowSpan ? ` rowspan="${c.rowSpan}"` : ''} style="${cellStyle}background:#eee;">${escapeHtml(c.text)}</th>`).join('')}</tr>`).join('');
  const body = (table?.body || []).map((row, i) => `<tr>${row.map((v, j) => `<td style="${cellStyle}${j === 0 ? '' : 'text-align:right;'}${table.boldRows?.has(i) ? 'font-weight:bold;' : ''}">${escapeHtml(v)}</td>`).join('')}</tr>`).join('');
  // Word shows a picture at its width in points; 0.75 pt a pixel, capped to fit a landscape page.
  const chartHtml = charts.map((c, i) => {
    const w = Math.min(Math.round(c.width * 0.75), 680);
    const h = Math.round(w * (c.height / c.width));
    return `<p style="font-weight:bold;margin:10pt 0 2pt;">${escapeHtml(c.caption)}</p><p><img src="${BASE}chart${i + 1}.png" width="${w}" height="${h}" alt="${escapeHtml(c.caption)}"></p>`;
  }).join('');
  const html = `<html xmlns:o="urn:schemas-microsoft-com:office:office" xmlns:w="urn:schemas-microsoft-com:office:word" xmlns="http://www.w3.org/TR/REC-html40">
<head><meta charset="utf-8"><title>${escapeHtml(title)}</title>
<!--[if gte mso 9]><xml><w:WordDocument><w:View>Print</w:View></w:WordDocument></xml><![endif]-->
<style>@page Section1{size:841.9pt 595.3pt;mso-page-orientation:landscape;margin:36pt;} div.Section1{page:Section1;} body{font-family:Arial,sans-serif;font-size:10.5pt;}</style>
</head><body><div class="Section1">
<h1 style="font-size:16pt;margin:0 0 4pt;">${escapeHtml(title)}</h1>
<p style="color:#555;font-size:9pt;margin:0 0 10pt;">${escapeHtml(subtitle)}</p>
${summary.map(t => `<p>${escapeHtml(t)}</p>`).join('\n')}
${chartHtml}
${table ? `<table style="border-collapse:collapse;margin-top:10pt;">${head}${body}</table>` : ''}
${note ? `<p style="color:#555;font-size:8pt;margin-top:8pt;">${escapeHtml(note)}</p>` : ''}
</div></body></html>`;

  const boundary = `----=_FteReport_${Date.now()}`;
  const parts = [
    `--${boundary}\r\nContent-Type: text/html; charset="utf-8"\r\nContent-Transfer-Encoding: base64\r\nContent-Location: ${BASE}report.htm\r\n\r\n${wrap64(utf8ToBase64(html))}\r\n`,
    ...charts.map((c, i) => `--${boundary}\r\nContent-Type: image/png\r\nContent-Transfer-Encoding: base64\r\nContent-Location: ${BASE}chart${i + 1}.png\r\n\r\n${wrap64(c.base64)}\r\n`),
  ];
  return `MIME-Version: 1.0\r\nContent-Type: multipart/related; boundary="${boundary}"; type="text/html"\r\n\r\n${parts.join('')}--${boundary}--\r\n`;
}

function utf8ToBase64(text) {
  const bytes = new TextEncoder().encode(text);
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}
const wrap64 = (b64) => b64.replace(/(.{76})/g, '$1\r\n');

export function downloadFile(filename, mimeType, content) {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// PDF: the report node's content in a new window with the app's styles,
// then the print dialog.
export function printReportDocument(node, title) {
  if (!node) return;
  const win = window.open('', '_blank');
  if (!win) { window.alert('Your browser blocked the report window. Allow pop-ups for this site, then try again.'); return; }
  const styles = [...document.querySelectorAll('link[rel="stylesheet"], style')].map(el => el.outerHTML).join('\n');
  win.document.open();
  win.document.write(`<!DOCTYPE html><html><head><meta charset="utf-8"><title>${escapeHtml(title)}</title>${styles}
<style>body{background:#fff;padding:24px;font-family:system-ui,sans-serif} @page{size:A4 landscape;margin:12mm} figure,table{break-inside:avoid} [data-no-export]{display:none !important}</style>
</head><body>${node.innerHTML}</body></html>`);
  win.document.close();
  win.focus();
  // Give the styles a moment to load before printing.
  setTimeout(() => win.print(), 500);
}
