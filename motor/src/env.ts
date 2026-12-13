import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

/** Raiz do projeto (pasta acima de src/). */
export const RAIZ = resolve(import.meta.dirname, '..');

const arquivoEnv = resolve(RAIZ, '.env');
if (existsSync(arquivoEnv)) process.loadEnvFile(arquivoEnv);

export type LayoutNfse = 'nt004' | 'nt009';

/**
 * Configuração gravada pelo app (tela de Ajustes). Fica só nesta máquina, fora do Git.
 * Variáveis de ambiente / .env têm prioridade sobre este arquivo.
 */
export interface ConfigLocal {
  pfxPath?: string;
  pfxSenha?: string;
  permitirProducao?: boolean;
  layoutProducao?: LayoutNfse;
}

const ARQUIVO_CONFIG = resolve(RAIZ, 'config-local.json');

export function lerConfigLocal(): ConfigLocal {
  if (!existsSync(ARQUIVO_CONFIG)) return {};
  try {
    return JSON.parse(readFileSync(ARQUIVO_CONFIG, 'utf8')) as ConfigLocal;
  } catch {
    return {};
  }
}

export function gravarConfigLocal(config: ConfigLocal): void {
  const tmp = `${ARQUIVO_CONFIG}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(config, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 });
  renameSync(tmp, ARQUIVO_CONFIG);
}

const layoutEnv = process.env.NFSE_LAYOUT_PRODUCAO;

/**
 * Lido a cada acesso: processos de vida longa (servidor MCP) enxergam na hora
 * o que a tela de ajustes gravou em config-local.json.
 */
export const env = {
  porta: Number(process.env.PORT) || 4321,
  dataDir: resolve(RAIZ, process.env.NFSE_DATA_DIR ?? 'data'),
  apiToken: (process.env.NFSE_API_TOKEN ?? '').trim(),
  /** Caminho do .pfx. Vazio = só o ambiente simulado funciona. */
  get pfxPath(): string {
    return (process.env.CERT_PFX_PATH ?? '').trim() || (lerConfigLocal().pfxPath ?? '').trim();
  },
  get pfxSenha(): string {
    return process.env.CERT_PASSWORD || lerConfigLocal().pfxSenha || '';
  },
  get permitirProducao(): boolean {
    return process.env.NFSE_PERMITIR_PRODUCAO ? process.env.NFSE_PERMITIR_PRODUCAO === 'true' : lerConfigLocal().permitirProducao === true;
  },
  get layoutProducao(): LayoutNfse {
    return (layoutEnv ?? lerConfigLocal().layoutProducao) === 'nt004' ? 'nt004' : 'nt009';
  },
};
