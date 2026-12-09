import { copyFile, mkdir } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { pdf as renderPdf } from 'pdf-to-img';
import pdf from 'pdf-parse';
import { createWorker, type Worker } from 'tesseract.js';
import { config } from './config.js';

const require = createRequire(import.meta.url);
const MAX_OCR_PAGES = 100;
let ocrWorker: Promise<Worker> | null = null;

async function localLanguagePath(): Promise<string> {
  const directory = path.join(path.dirname(config.hidriveIndexPath), 'tessdata');
  await mkdir(directory, { recursive: true, mode: 0o700 });
  for (const language of ['eng', 'deu']) {
    const packageInfo = require(`@tesseract.js-data/${language}`) as { langPath: string };
    await copyFile(
      path.join(packageInfo.langPath, `${language}.traineddata.gz`),
      path.join(directory, `${language}.traineddata.gz`),
    );
  }
  return directory;
}

async function worker(): Promise<Worker> {
  if (!ocrWorker) {
    ocrWorker = (async () => createWorker(['eng', 'deu'], 1, {
      langPath: await localLanguagePath(),
      cachePath: path.dirname(config.hidriveIndexPath),
      cacheMethod: 'readOnly',
      gzip: true,
    }))();
  }
  return ocrWorker;
}

export async function extractImageText(buffer: Buffer): Promise<string> {
  const recognizer = await worker();
  const result = await recognizer.recognize(buffer);
  return result.data.text.trim();
}

export async function extractPdfText(buffer: Buffer): Promise<string> {
  try {
    const parsed = await pdf(buffer);
    if (parsed.text.trim().length >= 40) return parsed.text;
  } catch {
    // Scanned or malformed PDFs may still be renderable for OCR.
  }

  const dataUrl = `data:application/pdf;base64,${buffer.toString('base64')}`;
  const document = await renderPdf(dataUrl, { scale: 2, format: 'jpg' });
  const recognizer = await worker();
  const pages: string[] = [];
  let pageNumber = 0;
  try {
    for await (const image of document) {
      pageNumber += 1;
      if (pageNumber > MAX_OCR_PAGES) break;
      const result = await recognizer.recognize(image);
      if (result.data.text.trim()) pages.push(result.data.text);
    }
  } finally {
    document.destroy();
  }
  return pages.join('\n\n');
}
