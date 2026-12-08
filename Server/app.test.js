const test = require('node:test');
const assert = require('node:assert');
const { once } = require('node:events');
const nodemailer = require('nodemailer');

// Never SMTP in a test: every transport is a jsonTransport, and the mails land in `sent`
const sent = [];
const createTransport = nodemailer.createTransport;
nodemailer.createTransport = () => {
    const transport = createTransport({ jsonTransport: true });
    return {
        sendMail: async (mail) => {
            const info = await transport.sendMail(mail);
            sent.push(JSON.parse(info.message));
            return info;
        }
    };
};

process.env.PORT = '0';
process.env.EMAIL_USER = 'formulier@example.com';
process.env.EMAIL_RECEIVER = 'ontvanger@example.com';
const server = require('./app');

let url;
let nextIp = 1;
const newIp = () => `198.51.100.${nextIp++}`;
const post = (body, ip = newIp()) => fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': ip },
    body: typeof body === 'string' ? body : JSON.stringify(body)
});
const valid = { name: 'Jan', email: 'jan@example.com', subject: 'Vraag', message: 'Hallo' };

test.before(async () => {
    if (!server.listening) await once(server, 'listening');
    url = `http://127.0.0.1:${server.address().port}/send-email`;
});
test.after(() => server.close());

test('contactformulier: bericht als tekst, HTML blijft tekst', async () => {
    const message = 'Hallo <a href="https://example.com/login">log in</a>';
    const res = await post({ ...valid, message });
    assert.strictEqual(res.status, 200);
    const mail = sent.at(-1);
    assert.strictEqual(mail.text, message);
    assert.strictEqual(mail.html, undefined);
    assert.strictEqual(mail.subject, 'Contactformulier: Vraag van Jan');
    assert.deepStrictEqual(mail.replyTo, [{ address: 'jan@example.com', name: '' }]);
    assert.deepStrictEqual(mail.to, [{ address: 'ontvanger@example.com', name: '' }]);
});

test('contactformulier: naam en onderwerp mogen leeg zijn', async () => {
    const res = await post({ name: '', email: 'jan@example.com', subject: '', message: 'Hallo' });
    assert.strictEqual(res.status, 200);
});

test('inschrijving: <b> en <br/> worden nette tekst', async () => {
    // Same format as InschrijfFormulier.jsx on the site
    const message = `
<b>Voornaam:</b> Jan<br/>
<b>Achternaam:</b> Jansen<br/>
<b>Opmerkingen:</b> geen
          `;
    const res = await post({ ...valid, subject: 'Inschrijving Babymassage', message });
    assert.strictEqual(res.status, 200);
    assert.strictEqual(sent.at(-1).text, 'Voornaam: Jan\nAchternaam: Jansen\nOpmerkingen: geen');
});

test('ongeldige invoer: 400 en geen mail', async () => {
    const cases = [
        {},
        { ...valid, email: undefined },
        { ...valid, email: 'geen-adres' },
        { ...valid, email: 'a@example.com, b@example.com' },
        { ...valid, email: 'a@example.com,b@example.com' },
        { ...valid, email: 'Naam <a@example.com>' },
        { ...valid, email: ['a@example.com'] },
        { ...valid, message: undefined },
        { ...valid, message: '   ' },
        { ...valid, message: { a: 1 } },
        { ...valid, name: 'x'.repeat(101) },
        { ...valid, subject: 'x'.repeat(201) },
        { ...valid, message: 'x'.repeat(10001) },
        { ...valid, message: '<b></b><br/>' },
        [valid],
    ];
    const before = sent.length;
    for (const body of cases) {
        const res = await post(body);
        assert.strictEqual(res.status, 400, JSON.stringify(body));
    }
    assert.strictEqual(sent.length, before);
});

test('kapotte JSON: 400 zonder stack trace', async () => {
    const res = await post('{"email":');
    assert.strictEqual(res.status, 400);
    const body = await res.text();
    assert.ok(!body.includes('node_modules'), body);
});

test('limiet per IP: de 6e mail in een uur geeft 429', async () => {
    const ip = newIp();
    for (let i = 0; i < 5; i++) {
        assert.strictEqual((await post(valid, ip)).status, 200);
    }
    assert.strictEqual((await post(valid, ip)).status, 429);
    assert.strictEqual((await post(valid)).status, 200);
});

test('limiet in totaal: na 20 mails in een uur 429, ook van een nieuw IP', async () => {
    while (sent.length < 20) {
        assert.strictEqual((await post(valid)).status, 200);
    }
    assert.strictEqual((await post(valid)).status, 429);
    assert.strictEqual(sent.length, 20);
});

test('CORS: alleen POST, alleen de eigen site', async () => {
    const preflight = (origin) => fetch(url, {
        method: 'OPTIONS',
        headers: { Origin: origin, 'Access-Control-Request-Method': 'POST' }
    });
    const res = await preflight('https://happybalancehouten.nl');
    assert.strictEqual(res.headers.get('access-control-allow-origin'), 'https://happybalancehouten.nl');
    assert.strictEqual(res.headers.get('access-control-allow-methods'), 'POST');
    const other = await preflight('https://example.com');
    assert.strictEqual(other.headers.get('access-control-allow-origin'), null);
});
