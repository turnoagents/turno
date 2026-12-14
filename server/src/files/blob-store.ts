/**
 * O armazenamento de objetos dos anexos, atrás de uma interface pequena.
 *
 * POR QUE UMA INTERFACE. O produto nasceu com os bytes no `bytea` do Postgres, e continua assim
 * quando ninguém configura um bucket. O caminho de objeto é uma opção do operador, não uma segunda
 * arquitetura: as rotas fazem `put`, `get`, `delete` e `head`, e o teste usa um driver em memória.
 * Sem configuração, `createBlobStore` devolve `undefined` e nada muda.
 *
 * A CHAVE É NOSSA, NÃO DO PROVEDOR. `attachments/<uuid>` é estável e reconstruível a partir da linha;
 * o prefixo do operador (`FILES_PREFIX`, padrão `openbot/`) é aplicado aqui, uma vez, para que a
 * migração de ida e volta não dependa de onde o bucket foi montado.
 *
 * CLIENTE NATIVO DO BUN, NÃO O SDK DA AWS. O servidor já roda em Bun 1.4, e o `S3Client` de
 * `bun` fala a mesma API S3 (AWS, MinIO, R2, Wasabi) sem trazer 47 pacotes e dezenas de MB para a
 * imagem. A interface `BlobStore` isola o resto do código; só este arquivo sabe qual cliente existe.
 *
 * NENHUMA CREDENCIAL PASSA POR LOG. O cliente recebe as chaves do ambiente e o resto do processo só
 * vê a chave do objeto.
 */
import { S3Client } from "bun";
import type { FilesConfig } from "../config";

/** O corpo de um objeto, já como stream, e o tamanho que o provedor declarou. */
export type BlobObject = {
  stream: ReadableStream<Uint8Array>;
  size: number;
};

export type BlobStore = {
  readonly kind: "s3";
  put(key: string, bytes: Uint8Array, contentType?: string): Promise<void>;
  /** `null` quando a chave não existe; erro de verdade quando o provedor não respondeu. */
  get(key: string): Promise<BlobObject | null>;
  head(key: string): Promise<{ size: number } | null>;
  delete(key: string): Promise<void>;
};

export class S3BlobStore implements BlobStore {
  readonly kind = "s3" as const;
  private readonly client: S3Client;
  private readonly prefix: string;

  constructor(config: FilesConfig, client?: S3Client) {
    this.client =
      client ??
      new S3Client({
        bucket: config.bucket,
        region: config.region,
        // O Bun chama de `virtualHostedStyle` o oposto do `forcePathStyle` do SDK.
        virtualHostedStyle: !config.forcePathStyle,
        ...(config.endpoint ? { endpoint: config.endpoint } : {}),
        ...(config.accessKeyId && config.secretAccessKey
          ? {
              accessKeyId: config.accessKeyId,
              secretAccessKey: config.secretAccessKey,
            }
          : {}),
      });
    this.prefix = config.prefix;
  }

  private fullKey(key: string): string {
    return `${this.prefix}${key}`;
  }

  async put(
    key: string,
    bytes: Uint8Array,
    contentType = "application/octet-stream",
  ): Promise<void> {
    await this.client.write(this.fullKey(key), bytes, {
      type: contentType,
    });
  }

  async get(key: string): Promise<BlobObject | null> {
    const file = this.client.file(this.fullKey(key));
    if (!(await file.exists())) return null;
    const stat = await file.stat();
    return {
      stream: file.stream() as unknown as ReadableStream<Uint8Array>,
      size: stat.size,
    };
  }

  async head(key: string): Promise<{ size: number } | null> {
    const file = this.client.file(this.fullKey(key));
    if (!(await file.exists())) return null;
    const stat = await file.stat();
    return { size: stat.size };
  }

  async delete(key: string): Promise<void> {
    await this.client.delete(this.fullKey(key));
  }
}

/**
 * Um driver em memória, para testes e para a simulação da migração.
 *
 * `failOn` existe para o teste de falha do armazenamento: a operação nomeada lança sem tocar no
 * mapa, como um bucket fora do ar.
 */
export class MemoryBlobStore implements BlobStore {
  readonly kind = "s3" as const;
  private readonly objects = new Map<string, Uint8Array>();
  failOn: "put" | "get" | "delete" | "head" | null = null;

  async put(key: string, bytes: Uint8Array): Promise<void> {
    if (this.failOn === "put") throw new Error("object store is unavailable");
    this.objects.set(key, new Uint8Array(bytes));
  }

  async get(key: string): Promise<BlobObject | null> {
    if (this.failOn === "get") throw new Error("object store is unavailable");
    const bytes = this.objects.get(key);
    if (!bytes) return null;
    return {
      stream: new Blob([bytes as unknown as BlobPart]).stream(),
      size: bytes.byteLength,
    };
  }

  async head(key: string): Promise<{ size: number } | null> {
    if (this.failOn === "head") throw new Error("object store is unavailable");
    const bytes = this.objects.get(key);
    return bytes ? { size: bytes.byteLength } : null;
  }

  async delete(key: string): Promise<void> {
    if (this.failOn === "delete")
      throw new Error("object store is unavailable");
    this.objects.delete(key);
  }

  /** Só para os testes: o conteúdo que ficou, sem passar pelo `get`. */
  peek(key: string): Uint8Array | undefined {
    return this.objects.get(key);
  }
}

export function createBlobStore(
  config: FilesConfig | undefined,
): BlobStore | undefined {
  return config ? new S3BlobStore(config) : undefined;
}
