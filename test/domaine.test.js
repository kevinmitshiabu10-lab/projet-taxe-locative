'use strict';
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const D = require('../server/lib/domaine');
const V = require('../server/lib/validate');
const { versCsv } = require('../server/lib/csv');
const auth = require('../server/lib/auth');

describe('Règles du domaine', () => {
  it('calcule la situation fiscale', () => {
    assert.equal(D.statutFiscal(undefined), 'Non taxée');
    assert.equal(D.statutFiscal({ du: 100, paye: 0, reste: 100 }), 'Impayé');
    assert.equal(D.statutFiscal({ du: 100, paye: 40, reste: 60 }), 'Partiel');
    assert.equal(D.statutFiscal({ du: 100, paye: 100, reste: 0 }), 'À jour');
    assert.equal(D.statutFiscal({ du: 100, paye: 130, reste: -30 }), 'À jour');
    assert.equal(D.statutFiscal({ du: 0, paye: 0, reste: 0 }), 'À jour');
  });

  it('plafonne l\'encaissé au dû (un trop-perçu ne gonfle pas le recouvrement)', () => {
    assert.equal(D.encaisse({ du: 100, paye: 130 }), 100);
    assert.equal(D.resteDu({ du: 100, paye: 130 }), 0);
    assert.equal(D.resteDu({ du: 100, paye: 30 }), 70);
  });

  it('normalise les numéros de téléphone congolais', () => {
    for (const t of ['0840000011', '+243840000011', '00243840000011', '243840000011', '840000011', '084 000 00 11', '+243 (84) 000-0011'])
      assert.equal(D.normaliserTel(t), '840000011', t);
    for (const t of ['', null, '123', '0740000011', '08400000112', 'abc', '+33612345678'])
      assert.equal(D.normaliserTel(t), null, String(t));
  });

  it('normalise le texte de recherche sans accents ni majuscules', () => {
    assert.equal(D.normaliser('  Hélène MBUYI '), 'helene mbuyi');
  });

  it('donne la date du jour au fuseau de Kinshasa, au format AAAA-MM-JJ', () => {
    assert.match(D.aujourdhui(), /^\d{4}-\d{2}-\d{2}$/);
  });
});

describe('Validation', () => {
  const echoue = (fn, champ) => assert.throws(fn, e => e.status === 400 && (!champ || e.details?.champ === champ));

  it('texte : retire les caractères de contrôle, refuse vide et trop long', () => {
    assert.equal(V.texte('  a\u0000b  ', 'x'), 'ab');
    echoue(() => V.texte('', 'nom'), 'nom');
    echoue(() => V.texte(12, 'nom'), 'nom');
    echoue(() => V.texte('a'.repeat(300), 'nom'), 'nom');
    assert.equal(V.texte(undefined, 'nom', { optionnel: true }), '');
  });

  it('entier et centimes : refuse les décimales et les valeurs hors bornes', () => {
    assert.equal(V.cents(1250, 'm'), 1250);
    assert.equal(V.cents('1250', 'm'), 1250);
    echoue(() => V.cents(12.5, 'm'), 'm');
    echoue(() => V.cents(-1, 'm'), 'm');
    echoue(() => V.cents('abc', 'm'), 'm');
    echoue(() => V.cents(0, 'm', { min: 1 }), 'm');
  });

  it('coordonnées et téléphone', () => {
    assert.equal(V.coordonnee('', 'lat', -90, 90), null);
    assert.equal(V.coordonnee('-4,325', 'lat', -90, 90), -4.325);
    echoue(() => V.coordonnee(120, 'lat', -90, 90), 'lat');
    assert.equal(V.telephone('0840000011', 't'), '+243840000011');
    assert.equal(V.telephone('', 't', { optionnel: true }), '');
    echoue(() => V.telephone('12', 't'), 't');
  });

  it('pagination : bornes', () => {
    assert.deepEqual(V.pagination({}), { page: 1, limit: 25 });
    assert.deepEqual(V.pagination({ page: '3', limit: '9999' }), { page: 3, limit: 100 });
    assert.deepEqual(V.pagination({ page: '-4', limit: '0' }), { page: 1, limit: 25 });
  });
});

describe('Export CSV', () => {
  it('neutralise l\'injection de formule et échappe les guillemets', () => {
    const csv = versCsv(['Nom'], [['=HYPERLINK("http://x")'], ['+1+1'], ['Jean "Pat" Mbuyi'], ['@SUM(A1)']]);
    assert.ok(csv.startsWith('﻿'));
    assert.ok(csv.includes('"\'=HYPERLINK(""http://x"")"'));
    assert.ok(csv.includes('"\'+1+1"') && csv.includes('"\'@SUM(A1)"'));
    assert.ok(csv.includes('"Jean ""Pat"" Mbuyi"'));
  });
});

describe('Authentification', () => {
  it('hache et vérifie un mot de passe, sans accepter un mauvais', async () => {
    const h = await auth.hasher('Secret-12345');
    assert.ok(h.startsWith('scrypt$'));
    assert.ok(await auth.verifier('Secret-12345', h));
    assert.ok(!(await auth.verifier('secret-12345', h)));
    assert.ok(!(await auth.verifier('x', 'format-invalide')));
  });

  it('jetons : signature, expiration, falsification', () => {
    const j = auth.creerJetons('s'.repeat(32), 1000);
    const t = j.signer({ uid: 'u1', ver: 0 });
    assert.equal(j.lire(t).uid, 'u1');
    assert.equal(j.lire(t + 'x'), null);
    assert.equal(auth.creerJetons('autre-secret-'.repeat(3)).lire(t), null);
    assert.equal(auth.creerJetons('s'.repeat(32), -1).lire(auth.creerJetons('s'.repeat(32), -1).signer({ uid: 'u1' })), null);
  });

  it('webhook : signature valide seulement avec le bon secret et le corps exact', () => {
    const brut = '{"a":1}', sig = auth.signerWebhook(brut, 'secret-assez-long-123');
    assert.ok(auth.webhookValide(brut, sig, 'secret-assez-long-123'));
    assert.ok(!auth.webhookValide(brut + ' ', sig, 'secret-assez-long-123'));
    assert.ok(!auth.webhookValide(brut, sig, 'autre-secret-assez-long'));
    assert.ok(!auth.webhookValide(brut, '', 'secret-assez-long-123'));
  });

  it('limiteur : bloque après le maximum d\'échecs, se réinitialise après un succès', () => {
    const l = new auth.Limiteur({ max: 3 });
    for (let i = 0; i < 3; i++) l.echec('k');
    assert.throws(() => l.verifier('k'), e => e.status === 429);
    l.reussite('k');
    assert.doesNotThrow(() => l.verifier('k'));
  });
});

describe('Configuration', () => {
  const { charger } = require('../server/config');
  it('refuse les réglages dangereux en production', () => {
    assert.throws(() => charger({ NODE_ENV: 'production' }), /SECRET|DB_DRIVER|simulateur|WEBHOOK/s);
    assert.throws(() => charger({ NODE_ENV: 'production', SECRET: 'x'.repeat(40), DB_DRIVER: 'mongo', WEBHOOK_SECRET: 'y'.repeat(20), PAIEMENT_DRIVER: 'simulateur' }), /simulateur/);
  });
  it('accepte une configuration de production complète', () => {
    const c = charger({ NODE_ENV: 'production', SECRET: 'x'.repeat(40), DB_DRIVER: 'mongo', WEBHOOK_SECRET: 'y'.repeat(20), PASSERELLE_URL: 'https://p.example' });
    assert.equal(c.simulation, false);
    assert.equal(c.paiement.driver, 'passerelle');
  });
});
