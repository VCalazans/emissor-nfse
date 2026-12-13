/**
 * Linha de comando, para rotina e automação sem abrir a tela.
 *
 *   node src/cli.ts status
 *   node src/cli.ts pendencias [--ambiente producao] [--mes AAAA-MM]
 *   node src/cli.ts previa  <modelo> [--ambiente ...] [--valor 320] [--competencia AAAA-MM-DD]
 *   node src/cli.ts emitir  <modelo> [--ambiente ...] [--valor 320] [--competencia AAAA-MM-DD] --sim
 *   node src/cli.ts reenviar [--ambiente ...]
 *
 * O ambiente padrão é "simulado". "emitir" só envia com --sim; sem ele, mostra a prévia e para.
 */
import { parseArgs } from 'node:util';
import * as nfse from './nfse.ts';
import { prepararDados } from './store.ts';

prepararDados();

const { values: op, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    ambiente: { type: 'string', default: 'simulado' },
    valor: { type: 'string' },
    competencia: { type: 'string' },
    mes: { type: 'string' },
    sim: { type: 'boolean', default: false },
    duplicada: { type: 'boolean', default: false },
  },
});
const [comando, modeloId] = positionals;
const brl = (v: number): string => v.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });

async function fazerPrevia() {
  if (!modeloId) throw new nfse.ErroApp('Informe o id do modelo. Veja os ids em data/modelos.json.');
  const pedido = nfse.pedidoDoModelo(modeloId, {
    ...(op.valor ? { valor: Number(op.valor.replace(',', '.')) } : {}),
    ...(op.competencia ? { competencia: op.competencia } : {}),
  });
  const p = await nfse.previa(op.ambiente, pedido);
  console.log(`\nAmbiente:    ${p.ambienteNome} · leiaute ${p.layout}`);
  console.log(`DPS:         série ${p.serie}, nº previsto ${p.numeroPrevisto}`);
  console.log(`Tomador:     ${p.resumo.tomador}`);
  console.log(`Serviço:     ${p.resumo.servico}`);
  console.log(`Descrição:   ${p.resumo.descricao}`);
  console.log(`Competência: ${p.resumo.competencia}`);
  console.log(`Valor:       ${brl(p.resumo.valor)}`);
  for (const a of p.avisos) console.log(`AVISO:       ${a}`);
  return p;
}

try {
  if (comando === 'status') {
    const e = nfse.estado();
    console.log(`Empresa:     ${e.empresa ? `${e.empresa.razaoSocial} (${e.empresa.cnpj})` : 'não cadastrada'}`);
    for (const p of e.problemasEmpresa) console.log(`  falta: ${p}`);
    console.log(`Certificado: ${e.certificado.ok ? `${e.certificado.titular}, vence em ${e.certificado.diasRestantes} dias` : e.certificado.erro}`);
    for (const a of e.ambientes) console.log(`${a.id.padEnd(12)} ${a.habilitado ? 'ok' : `bloqueado: ${a.bloqueio}`} · leiaute ${a.layout} · próximo nDPS ${a.proximoNumero}`);
  } else if (comando === 'pendencias') {
    const lista = nfse.pendencias(op.ambiente, op.mes);
    if (!lista.length) console.log('Nenhuma nota mensal pendente.');
    for (const m of lista) console.log(`${m.id.padEnd(24)} ${m.tomador.nome} · ${brl(m.valor)}`);
  } else if (comando === 'previa') {
    await fazerPrevia();
  } else if (comando === 'emitir') {
    const p = await fazerPrevia();
    if (!op.sim) {
      console.log('\nNada foi enviado. Repita com --sim para emitir.');
    } else {
      const nota = await nfse.emitir(p.previaId, { permitirDuplicada: op.duplicada });
      console.log(`\nResultado:   ${nota.status.toUpperCase()}${nota.numeroNfse ? ` · NFS-e nº ${nota.numeroNfse}` : ''}`);
      if (nota.chaveAcesso) console.log(`Chave:       ${nota.chaveAcesso}`);
      if (nota.mensagem) console.log(`Mensagem:    ${nota.mensagem}`);
      if (nota.status !== 'autorizada') process.exitCode = 2;
    }
  } else if (comando === 'reenviar') {
    console.log(await nfse.reenviarPendentes(op.ambiente));
  } else {
    console.log('Comandos: status | pendencias | previa <modelo> | emitir <modelo> --sim | reenviar   (opções: --ambiente simulado|homologacao|producao, --valor, --competencia, --mes, --duplicada)');
    process.exitCode = 1;
  }
} catch (e) {
  console.error(`ERRO: ${e instanceof Error ? e.message : String(e)}`);
  process.exitCode = 1;
} finally {
  await nfse.encerrar();
}
