/**
 * Domain errors for Live Pages (#774).
 */

export class PageNotFoundError extends Error {
  readonly status = 404;
  constructor(message = "Página não encontrada.") {
    super(message);
    this.name = "PageNotFoundError";
  }
}

export class PageValidationError extends Error {
  readonly status = 400;
  readonly code: string;
  constructor(message: string, code = "invalid_page_document") {
    super(message);
    this.name = "PageValidationError";
    this.code = code;
  }
}

export class PageVersionConflictError extends Error {
  readonly status = 409;
  readonly expectedVersion: number;
  readonly currentVersion: number;
  constructor(expectedVersion: number, currentVersion: number) {
    super(
      `Conflito de versão: esperado v${expectedVersion}, mas a página já está na v${currentVersion}.`,
    );
    this.name = "PageVersionConflictError";
    this.expectedVersion = expectedVersion;
    this.currentVersion = currentVersion;
  }
}

export class PagePermissionError extends Error {
  readonly status = 403;
  constructor(message = "Sem permissão para editar esta página.") {
    super(message);
    this.name = "PagePermissionError";
  }
}

export class PageRateLimitError extends Error {
  readonly status = 429;
  readonly retryAfterSeconds: number;
  constructor(retryAfterSeconds: number, locale: "pt-BR" | "en" = "pt-BR") {
    super(
      locale === "en"
        ? `Targeted edit limit reached (20 per hour). Try again in ${Math.max(1, Math.ceil(retryAfterSeconds / 60))} minute(s).`
        : `Limite de edições dirigidas atingido (20 por hora). Tente novamente em ${Math.max(1, Math.ceil(retryAfterSeconds / 60))} minuto(s).`,
    );
    this.name = "PageRateLimitError";
    this.retryAfterSeconds = retryAfterSeconds;
  }
}
