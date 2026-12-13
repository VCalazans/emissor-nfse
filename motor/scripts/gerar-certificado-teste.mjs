// Gera um certificado A1 FALSO (autoassinado) só para testes offline da prévia/assinatura.
// Não serve para falar com a Receita. Uso: node scripts/gerar-certificado-teste.mjs [saida.pfx] [senha] [cnpj]
import forge from 'node-forge';
import { writeFileSync } from 'node:fs';

const [saida = 'certificado-teste.pfx', senha = 'teste', cnpj = '12345678000195'] = process.argv.slice(2);
const chaves = forge.pki.rsa.generateKeyPair(2048);
const cert = forge.pki.createCertificate();
cert.publicKey = chaves.publicKey;
cert.serialNumber = '01';
cert.validity.notBefore = new Date(Date.now() - 86_400_000);
cert.validity.notAfter = new Date(Date.now() + 365 * 86_400_000);
const attrs = [
  { name: 'commonName', value: `EMPRESA DE TESTE LTDA:${cnpj}` },
  { name: 'countryName', value: 'BR' },
  { name: 'organizationName', value: 'ICP-Brasil (FALSO - TESTE)' },
];
cert.setSubject(attrs);
cert.setIssuer(attrs);
cert.sign(chaves.privateKey, forge.md.sha256.create());
const p12 = forge.pkcs12.toPkcs12Asn1(chaves.privateKey, [cert], senha, { algorithm: '3des' });
writeFileSync(saida, Buffer.from(forge.asn1.toDer(p12).getBytes(), 'binary'));
console.log(`Certificado de TESTE gravado em ${saida} (senha: ${senha})`);
