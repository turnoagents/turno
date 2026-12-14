declare module "word-extractor" {
  /**
   * The part of `word-extractor` this app uses: read a `.doc` and hand back its text sections.
   *
   * The package ships no type declarations. It is CommonJS, and Bun resolves its `module.exports`
   * as the default import, so the declaration names a default class rather than an `export =`.
   */
  export default class WordExtractor {
    extract(input: Buffer | string): Promise<{
      getBody(): string;
      getHeaders(): string;
      getFooters(): string;
      getFootnotes(): string;
      getEndnotes(): string;
      getAnnotations(): string;
    }>;
  }
}
