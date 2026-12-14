// Monta dist/index.html: a página + os arquivos do motor embutidos (a página os grava no computador ao instalar).
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

const MOTOR = resolve(import.meta.dirname, process.env.NFSE_MOTOR ?? '../motor');
const ler = (p) => readFileSync(resolve(MOTOR, p), 'utf8');
const versao = /'([^']+)'/.exec(ler('src/versao.ts'))[1];

const pkg = JSON.parse(ler('package.json'));
pkg.version = versao;
pkg.scripts = { cli: 'node src/cli.ts', rpc: 'node src/rpc.ts', mcp: 'node src/mcp.ts' };

// Edições: app completo (padrão), --vitrine (só demonstração, sem acesso ao computador) e --pessoal (uso do autor, com dados de exemplo locais).
const VITRINE = process.argv.includes('--vitrine');
const PESSOAL = process.argv.includes('--pessoal');
const PUBLICA = !PESSOAL;
const NOME = PESSOAL ? 'Emissor NFS-e local' : 'Emissor NFS-e aberto';
const REPO_URL = process.env.NFSE_REPO_URL ?? 'https://github.com/VCalazans/emissor-nfse';

const LEIAME = `# Motor do ${NOME}

Esta pasta é mantida pelo app "${NOME}" do Claude. O app grava aqui o código do motor e o chama a cada ação.

- \`data/\` guarda empresa, modelos, notas, XML e PDF. Faça backup dela.
- \`config-local.json\` guarda o caminho e a senha do certificado. Não compartilhe.
- \`src/\` e \`package*.json\` são reescritos quando o app atualiza o motor.
- \`src/mcp.ts\` é o servidor MCP: ligado ao Claude desktop pelo botão dos Ajustes, deixa emitir e consultar notas por conversa.

Uso pela linha de comando, sem abrir o app:

    node src/cli.ts status
`;

const arquivos = {
  'package.json': `${JSON.stringify(pkg, null, 2)}\n`,
  'package-lock.json': ler('package-lock.json'),
  '.gitignore': ler('.gitignore'),
  'LEIAME.md': LEIAME,
  'src/env.ts': ler('src/env.ts'),
  'src/store.ts': ler('src/store.ts'),
  'src/nfse.ts': ler('src/nfse.ts'),
  'src/rpc.ts': ler('src/rpc.ts'),
  'src/historico.ts': ler('src/historico.ts'),
  'src/conversa.ts': ler('src/conversa.ts'),
  'src/rotina.ts': ler('src/rotina.ts'),
  'src/lote.ts': ler('src/lote.ts'),
  'src/mcp.ts': ler('src/mcp.ts'),
  'src/cli.ts': ler('src/cli.ts'),
  'src/versao.ts': ler('src/versao.ts'),
  // A edição pública começa sem empresa nem modelos: cada pessoa cadastra os seus.
  ...(PUBLICA ? {} : {
    'data-exemplo/empresa.json': ler('data-exemplo/empresa.json'),
    'data-exemplo/modelos.json': ler('data-exemplo/modelos.json'),
  }),
};

// O lock precisa refletir a versão do package.json embutido.
const lock = JSON.parse(arquivos['package-lock.json']);
lock.version = versao;
if (lock.packages?.['']) lock.packages[''].version = versao;
arquivos['package-lock.json'] = `${JSON.stringify(lock, null, 2)}\n`;

const seguro = (texto) => texto.replace(/</g, '\\u003c');
// A vitrine não instala nada: vai sem os arquivos do motor.
const json = seguro(JSON.stringify({ versao, arquivos: VITRINE ? {} : arquivos }));
const demo = PUBLICA ? seguro(readFileSync(resolve(import.meta.dirname, 'demo.json'), 'utf8')) : 'null';
let pagina = readFileSync(resolve(import.meta.dirname, 'pagina.html'), 'utf8');
for (const m of ['__MOTOR_JSON__', '__DEMO_JSON__', '__EDICAO__', '__PASTA_PADRAO__', '__REPO_URL__', '__PEDIDO_JSON__']) if (!pagina.includes(m)) throw new Error(`marcador ausente: ${m}`);
// Pedido de instalação mostrado na demonstração: aponta para o app completo desta versão e fixa o SHA-256 dele.
// Por isso a vitrine é montada depois do app completo.
let pedido = '';
if (VITRINE) {
  const app = resolve(import.meta.dirname, process.env.NFSE_APP_PRONTO ?? '../dist/emissor-nfse.html');
  if (!existsSync(app)) throw new Error('monte o app completo antes da vitrine: falta dist/emissor-nfse.html');
  const conteudo = readFileSync(app);
  if (!conteudo.includes(`"versao":"${versao}"`)) throw new Error('dist/emissor-nfse.html é de outra versão: monte o app completo de novo');
  const sha = createHash('sha256').update(conteudo).digest('hex');
  pedido = [
    `Instale para mim o app "${NOME}", versão v${versao}. Ele é de código aberto: ${REPO_URL}`,
    '',
    `1. Baixe este arquivo, sem alterar nada: ${REPO_URL.replace('https://github.com/', 'https://raw.githubusercontent.com/')}/v${versao}/dist/emissor-nfse.html`,
    `2. Confira o SHA-256 do arquivo baixado. Tem que ser ${sha}. Se for diferente, pare e me avise.`,
    `3. Publique o arquivo como um artefato HTML meu, a partir do arquivo em disco e sem reescrever o conteúdo, com o título "${NOME}". Declare nele a capacidade "desktop", sem configurações, e deixe o artefato privado.`,
    '4. Depois me diga para abrir o artefato no app Claude para desktop, escolher "Instalar como app" e conceder o acesso ao computador. Esses cliques são meus.',
    '5. Em seguida me acompanhe na configuração, um passo de cada vez, esperando eu confirmar: instalar o motor pela tela do app (ele baixa o Node.js próprio se precisar), cadastrar a empresa, escolher o certificado, ler as notas da Receita e emitir uma nota de teste na Produção Restrita. Por fim, se eu quiser emitir pela conversa, me diga para clicar em "Ligar no Claude desktop", nos Ajustes do app, e depois fechar e abrir o Claude: o próprio app grava a ligação, você não edita a configuração do Claude por mim. Use como guia o arquivo skill/emissor-nfse/SKILL.md do mesmo repositório, na mesma versão. Se algo falhar, peça a mensagem que o app mostra.',
    '',
    'Regras: nunca me peça a senha nem o arquivo do certificado na conversa, eu digito a senha só dentro do app. Toda nota passa por prévia e pela minha confirmação antes de ser emitida.',
    '',
    'Estou ciente de que o app pede acesso total ao computador para ler o certificado e rodar o motor, e de que o motor baixa dependências pelo npm na primeira execução.',
  ].join('\n');
  // O mesmo texto fica em dist/PEDIDO.txt, para quem chega pelo repositório.
  if (!process.env.NFSE_SAIDA) writeFileSync(resolve(import.meta.dirname, '../dist/PEDIDO.txt'), `${pedido}\n`);
}
let saida = pagina
  .replace('__PEDIDO_JSON__', () => seguro(JSON.stringify(pedido)))
  .replace('__EDICAO__', VITRINE ? 'vitrine' : PUBLICA ? 'publica' : 'pessoal')
  .replace('__REPO_URL__', PESSOAL ? '' : REPO_URL)
  .replace('__PASTA_PADRAO__', PUBLICA ? 'emissor-nfse' : 'nfse-local')
  .replace('__DEMO_JSON__', () => demo)
  .replace('__MOTOR_JSON__', () => json);
if (PUBLICA) {
  saida = saida.replaceAll('Emissor NFS-e local', NOME);
  // Trava opcional: termos que não podem sair na edição pública (um por linha, em app/termos-proibidos.txt, fora do repositório).
  const lista = resolve(import.meta.dirname, 'termos-proibidos.txt');
  const proibidos = existsSync(lista) ? readFileSync(lista, 'utf8').split('\n').map((l) => l.trim()).filter(Boolean) : [];
  for (const proibido of proibidos) {
    if (saida.includes(proibido)) throw new Error(`a edição pública ainda contém "${proibido}"`);
  }
}
if (VITRINE) {
  // Sem pedido de acesso ao computador: sai a permissão declarada e a chamada à capacidade.
  const manifesto = '<script type="application/json" id="claude-artifacts-manifest">{"permissions": ["full-access"]}</script>\n';
  const chamada = "window.claude.use('desktop')";
  if (!saida.includes(manifesto) || !saida.includes(chamada)) throw new Error('a página mudou: revise a montagem da vitrine');
  saida = saida.replace(manifesto, '').replace(chamada, 'Promise.resolve(null)')
    .replaceAll("'full-access'", "'sem-uso-na-vitrine'")
    .replace(`<title>${NOME}</title>`, `<title>${NOME} · demonstração</title>`);
}
const SAIDA = process.env.NFSE_SAIDA ?? (PESSOAL ? 'dist/index.html' : VITRINE ? '../dist/vitrine.html' : '../dist/emissor-nfse.html');
const destino = resolve(import.meta.dirname, SAIDA);
mkdirSync(resolve(destino, '..'), { recursive: true });
writeFileSync(destino, saida);
console.log(`${NOME}, motor ${versao}: ${Object.keys(arquivos).length} arquivos, página com ${saida.length / 1000 | 0} KB -> ${destino}`);
