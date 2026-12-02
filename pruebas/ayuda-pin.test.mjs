import test from 'node:test';
import assert from 'node:assert/strict';

process.env.WHATSAPP_BUSINESS_NUMBER = '59157181665';
const { urlAyudaPinWhatsapp } = await import('../src/servicios/activacionWhatsapp.js');
const { config } = await import('../src/config.js');

const texto = (url) => decodeURIComponent(new URL(url).searchParams.get('text'));

test('Ayuda de PIN: abre WhatsApp al número de verificación con el celular dentro del mensaje', () => {
  const url = urlAyudaPinWhatsapp({ telefono: '+59171234567' });
  assert.ok(url.startsWith('https://wa.me/59157181665?text='));
  assert.match(texto(url), /^PIN OLVIDADO:/);
  assert.match(texto(url), /\+59171234567/);
});

test('Ayuda de PIN: sin celular, el mensaje invita a escribirlo', () => {
  const t = texto(urlAyudaPinWhatsapp({}));
  assert.match(t, /^PIN OLVIDADO:/);
  assert.match(t, /celular registrado es:\s*$/);
});

test('Ayuda de PIN: si no hay número de WhatsApp configurado devuelve null', (t) => {
  const original = config.whatsappBusinessNumber;
  t.after(() => { config.whatsappBusinessNumber = original; });
  config.whatsappBusinessNumber = '';
  assert.equal(urlAyudaPinWhatsapp({ telefono: '+59171234567' }), null);
});
