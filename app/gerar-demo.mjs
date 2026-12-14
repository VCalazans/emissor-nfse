// Gera demo.json: o retrato que a edição pública mostra fora do app instalado.
// Roda o motor de verdade sobre dados fictícios, para o formato ser exatamente o do app.
import { execFileSync } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

const MOTOR = resolve(import.meta.dirname, process.env.NFSE_MOTOR ?? '../motor');
const DADOS = '/tmp/nfse-demo-dados';
rmSync(DADOS, { recursive: true, force: true });
mkdirSync(resolve(DADOS, 'notas'), { recursive: true });
const gravar = (nome, v) => writeFileSync(resolve(DADOS, nome), JSON.stringify(v, null, 2));

const hoje = new Date(Date.now() - 3 * 3600_000);
const mesAtras = (n) => { const d = new Date(Date.UTC(hoje.getUTCFullYear(), hoje.getUTCMonth() - n, 1)); return d.toISOString().slice(0, 7); };

const EMPRESA = {
  cnpj: '12345678000195', razaoSocial: 'EMPRESA EXEMPLO SERVICOS LTDA', codMunicipio: '4202404', email: 'contato@exemplo.com.br',
  regime: { opSimpNac: '3', regApTribSN: '1', regEspTrib: '0' }, serie: '1', pTotTribSN: 6.5, rbt12Manual: null, metaMensal: 30000,
};
const end = (n) => ({ codMunicipio: '4202404', cep: '89010000', logradouro: 'Rua de Exemplo', numero: String(n), bairro: 'Centro' });
const ALFA = { tipo: 'CNPJ', documento: '11222333000181', nome: 'CLIENTE EXEMPLO ALFA LTDA', email: 'financeiro@alfa.exemplo', endereco: end(100) };
const BETA = { tipo: 'CNPJ', documento: '11444777000161', nome: 'CLIENTE EXEMPLO BETA S.A.', endereco: end(200) };
const DELTA = { tipo: 'CNPJ', documento: '99999999000191', nome: 'CLIENTE EXEMPLO DELTA ME', endereco: end(300) };
const GAMA = { tipo: 'CPF', documento: '12345678909', nome: 'FULANO DE TAL (EXEMPLO)' };
const SUPORTE = { cTribNac: '010101', cNBS: '115021000', descricao: 'Suporte e manutenção de sistemas' };
const HORAS = { cTribNac: '010101', cNBS: '115021000', descricao: 'Desenvolvimento de sistemas - horas do mês' };
const HOSPEDAGEM = { cTribNac: '010601', descricao: 'Hospedagem e monitoramento de site' };
const CONSULTA = { cTribNac: '170101', descricao: 'Consultoria avulsa' };

let nsu = 0, numero = 0;
const notas = [];
const nota = (mes, dia, tomador, servico, valor, cancelada = false) => {
  numero++; nsu++;
  const comp = `${mes}-${String(dia).padStart(2, '0')}`;
  notas.push({
    chave: `4202404212345678000195000000000${String(numero).padStart(6, '0')}26${String(1000000 + numero)}`.slice(0, 50).padEnd(50, '0'),
    numero: String(numero), emitidaEm: `${comp}T13:00:00.000Z`, competencia: comp, tomador, servico, valor,
    serie: '70000', nDPS: String(numero), regime: EMPRESA.regime, pTotTribSN: 6.5, cancelada, nsu,
  });
};
const valoresBeta = [7200, 8400, 6900, 9100, 7800, 8650, 9300];
for (let n = 6; n >= 0; n--) {
  const mes = mesAtras(n);
  if (n > 0) nota(mes, 5, ALFA, SUPORTE, 2400); // a do mês atual fica como pendência
  nota(mes, n === 0 ? 3 : 10, BETA, HORAS, valoresBeta[6 - n]);
  if (n > 0 && n <= 4) nota(mes, 8, DELTA, HOSPEDAGEM, 890); // também fica pendente no mês atual
  if (n === 3) nota(mes, 18, GAMA, CONSULTA, 1500);
  if (n === 2) nota(mes, 20, GAMA, CONSULTA, 900, true);
}
gravar('empresa.json', EMPRESA);
gravar('modelos.json', [{ id: 'alfa-mensal', nome: 'CLIENTE EXEMPLO ALFA LTDA · mensal', tomador: ALFA, servico: { ...SUPORTE, descricao: 'Suporte e manutenção de sistemas' }, valor: 2400, recorrencia: 'mensal' },
  { id: 'delta-mensal', nome: 'CLIENTE EXEMPLO DELTA ME · mensal', tomador: DELTA, servico: HOSPEDAGEM, valor: 890, recorrencia: 'mensal' }]);
notas.sort((a, b) => b.emitidaEm.localeCompare(a.emitidaEm)); // o motor guarda da mais nova para a mais antiga
gravar('historico.json', { ultimoNsu: nsu, sincronizadoEm: new Date().toISOString(), recebidas: 12, chavesCanceladas: notas.filter((x) => x.cancelada).map((x) => x.chave), notas });

const rpc = (pedido) => {
  const saida = execFileSync('node', ['src/rpc.ts'], { cwd: MOTOR, input: JSON.stringify(pedido), env: { ...process.env, NFSE_DATA_DIR: DADOS, NFSE_PFX_PATH: '', NFSE_PFX_SENHA: '' }, encoding: 'utf8' });
  const r = JSON.parse(saida.trim().split('\n').filter((l) => l.startsWith('{"ok"')).pop());
  if (!r.ok) throw new Error(`${pedido.acao}: ${r.erro}`);
  return r.dado;
};
const tudo = rpc({ acao: 'tudo', ambiente: 'simulado' });
const pedido = { tomador: ALFA, servico: SUPORTE, valor: 2400, competencia: tudo.estado.hoje };
const previa = rpc({ acao: 'previa', ambiente: 'simulado', pedido });
const notaModelo = rpc({ acao: 'emitir', ambiente: 'simulado', pedido, confere: previa.confere });
// O certificado aparece como configurado, com um titular fictício.
const validade = new Date(Date.now() + 300 * 86400_000).toISOString().slice(0, 10);
tudo.estado.certificado = { ...tudo.estado.certificado, configurado: true, ok: true, erro: undefined, titular: 'EMPRESA EXEMPLO SERVICOS LTDA:12345678000195', cnpj: '12345678000195', validoAte: `${validade}T12:00:00.000Z`, diasRestantes: 300, confereComEmpresa: true };
writeFileSync(resolve(import.meta.dirname, 'demo.json'), JSON.stringify({ tudo, previa, nota: notaModelo }));
console.log('demo.json:', notas.length, 'notas no histórico,', tudo.pendencias?.length ?? '?', 'pendência(s)');
console.log('certificado (forma real):', JSON.stringify(tudo.estado.certificado));
console.log('previa:', JSON.stringify({ ...previa, xml: '…' }).slice(0, 900));
console.log('nota:', JSON.stringify(notaModelo).slice(0, 700));
