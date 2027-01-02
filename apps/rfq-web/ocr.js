// TAP-141: reads the text of a photo or a scan here, in the browser. The picture goes nowhere; the server gets the words with their places.
// Loaded only when a person asks for it: the recogniser with its languages is about 11 MB, once.
const MAX_PAGE_MS = 90_000;
const within = (work, ms) => { let timer; return Promise.race([work, new Promise((_, fail) => { timer = setTimeout(() => fail(new Error('slow')), ms); })]).finally(() => clearTimeout(timer)); };

/** `pictures`: addresses of the pages in their order. Gives [page, left, right, middle, height, confidence, text] for every word. */
export async function recognize(pictures, tell) {
  const { default: { createWorker } } = await import('/app/ocr/tesseract.js');
  let page = 0;
  const worker = await within(createWorker(['rus', 'kaz', 'eng'], 1, { workerPath: '/app/ocr/worker.js', corePath: '/app/ocr/core.js', langPath: '/app/ocr', workerBlobURL: false, cacheMethod: 'none', gzip: true,
    logger: (x) => { if (x.status === 'recognizing text') tell(page, pictures.length, Math.round(x.progress * 100)); }, errorHandler: () => {} }), MAX_PAGE_MS);
  try {
    await worker.setParameters({ tessedit_pageseg_mode: '3', preserve_interword_spaces: '1' });
    const words = [];
    for (const address of pictures) {
      page += 1;
      tell(page, pictures.length, 0);
      const answer = address instanceof Blob ? new Response(address) : await fetch(address, { credentials: 'same-origin' });
      if (!answer.ok) throw new Error('picture');
      const { data } = await within(worker.recognize(await answer.blob(), {}, { blocks: true, text: false }), MAX_PAGE_MS);
      for (const block of data.blocks ?? []) for (const part of block.paragraphs) for (const line of part.lines) {
        const { y0, y1 } = line.bbox;
        for (const x of line.words) if (x.text.trim()) words.push([page, x.bbox.x0, x.bbox.x1, Math.round((y0 + y1) / 2), Math.max(1, y1 - y0), Math.max(0, Math.round(x.confidence)), x.text]);
      }
    }
    return words;
  } finally { await worker.terminate(); }
}
