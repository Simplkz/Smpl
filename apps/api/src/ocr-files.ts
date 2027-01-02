import { Controller, Get, Header, NotFoundException, Param, Res, StreamableFile } from '@nestjs/common';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

// TAP-141: the open recogniser (tesseract.js, Apache-2.0; language data, MIT) runs in the browser of the buyer: the picture goes to no
// outside service. Its files come from this origin and are read when first asked for. WebAssembly is allowed to its worker only:
// a worker has a policy of its own, and the policy of the page stays as strict as it was.
const at = (name: string) => dirname(require.resolve(`${name}/package.json`));
const files: Record<string, () => string> = {
  'pdf-5-4-624.js': () => join(at('pdfjs-dist'), 'legacy/build/pdf.min.mjs'),
  'pdf-worker-5-4-624.js': () => join(at('pdfjs-dist'), 'legacy/build/pdf.worker.min.mjs'),
  'pdf-license.txt': () => join(at('pdfjs-dist'), 'LICENSE'),
  'tesseract.js': () => join(at('tesseract.js'), 'dist/tesseract.esm.min.js'),
  'worker.js': () => join(at('tesseract.js'), 'dist/worker.min.js'),
  'core.js': () => join(at('tesseract.js-core'), 'tesseract-core-simd-lstm.wasm.js'),
  ...Object.fromEntries(['rus', 'kaz', 'eng'].map((x) => [`${x}.traineddata.gz`, () => join(at(`@tesseract.js-data/${x}`), `4.0.0_best_int/${x}.traineddata.gz`)])),
};
export const ocrWorkerPolicy = "default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; connect-src 'self'";
export const ocrFiles = () => Object.entries(files).map(([name, path]) => [name, path()] as const);
const kept = new Map<string, Buffer>();

@Controller('app/ocr')
export class OcrFilesController {
  @Get(':name')
  @Header('Cache-Control', 'public, max-age=604800')
  @Header('X-Content-Type-Options', 'nosniff')
  file(@Param('name') name: string, @Res({ passthrough: true }) response: { setHeader(name: string, value: string): void }) {
    if (!Object.hasOwn(files, name)) throw new NotFoundException();
    let body = kept.get(name);
    if (!body) { body = readFileSync(files[name]()); kept.set(name, body); }
    if (name === 'worker.js') response.setHeader('Content-Security-Policy', ocrWorkerPolicy);
    return new StreamableFile(body, { type: name.endsWith('.js') ? 'text/javascript; charset=utf-8' : 'application/octet-stream', length: body.length });
  }
}
