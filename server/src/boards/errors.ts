/**
 * Domain error classes for Collaborative Boards (#789).
 */

export class BoardNotFoundError extends Error {
  constructor(message = "Quadro não encontrado.") {
    super(message);
    this.name = "BoardNotFoundError";
  }
}

export class BoardPermissionError extends Error {
  constructor(message = "Sem permissão para acessar este quadro.") {
    super(message);
    this.name = "BoardPermissionError";
  }
}

export class BoardValidationError extends Error {
  readonly code: string;
  constructor(message: string, code = "invalid_board_document") {
    super(message);
    this.name = "BoardValidationError";
    this.code = code;
  }
}

export class BoardVersionConflictError extends Error {
  readonly expectedVersion: number;
  readonly currentVersion: number;
  constructor(expectedVersion: number, currentVersion: number) {
    super(
      `Conflito de versão: esperado v${expectedVersion}, mas o quadro está em v${currentVersion}.`,
    );
    this.name = "BoardVersionConflictError";
    this.expectedVersion = expectedVersion;
    this.currentVersion = currentVersion;
  }
}

export class BoardConnectionLimitError extends Error {
  readonly limit: number;
  constructor(limit: number) {
    super(`Limite de ${limit} conexões simultâneas neste quadro atingido.`);
    this.name = "BoardConnectionLimitError";
    this.limit = limit;
  }
}
