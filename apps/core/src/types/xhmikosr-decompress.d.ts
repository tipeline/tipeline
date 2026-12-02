declare module '@xhmikosr/decompress' {
  export interface DecompressEntry {
    data: Buffer;
    mode: number;
    mtime: Date | string;
    path: string;
    type: 'file' | 'directory' | 'link' | 'symlink';
    linkname?: string;
  }

  export interface DecompressOptions {
    filter?: (file: DecompressEntry) => boolean;
    map?: (file: DecompressEntry) => DecompressEntry;
    plugins?: unknown[];
    strip?: number;
  }

  export default function decompress(
    input: string | Buffer,
    output?: string | DecompressOptions,
    options?: DecompressOptions
  ): Promise<DecompressEntry[]>;
}
