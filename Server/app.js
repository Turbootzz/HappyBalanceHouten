const express = require('express');
const nodemailer = require('nodemailer');
const bodyParser = require('body-parser');
const cors = require('cors');
require('dotenv').config();

const app = express();
const PORT = process.env.PORT || 5000;

// Middleware
const allowedOrigins = [
  'https://happybalancehouten.nl',
  'https://www.happybalancehouten.nl',
  'http://localhost:3000',
];

app.use(cors({
    origin: allowedOrigins,
    methods: ['POST']
}));
app.use(bodyParser.json());

// The contact form on the site does not require name or subject
const MAX_LENGTH = { name: 100, email: 254, subject: 200, message: 10000 };
// One address only: Nodemailer reads commas, semicolons, brackets and quotes as more addresses or a name
const EMAIL = /^[^\s@,;:<>()"]+@[^\s@,;:<>()"]+\.[^\s@,;:<>()"]+$/;

// Plain text, so no HTML from outside reaches the inbox; the signup form on the site sends <b> and <br/>
const toText = (message) => message.replace(/<br\s*\/?>\n?/gi, '\n').replace(/<\/?b>/gi, '').trim();

function isValid(fields) {
    return Object.entries(MAX_LENGTH).every(([key, max]) => typeof fields[key] === 'string' && fields[key].length <= max)
        && EMAIL.test(fields.email)
        && toText(fields.message) !== '';
}

// Mails per hour, also in total: a script with many addresses must not get the Strato account blocked.
// Failed sends count too: they are attempts at Strato as well.
// shortcut: counters in memory, a restart resets them; move to Cloudflare or Turnstile if abuse gets past this
const MAX_PER_IP = 5;
const MAX_TOTAL = 20;
const sentPerIp = new Map();
let sentTotal = 0;
setInterval(() => { sentPerIp.clear(); sentTotal = 0; }, 60 * 60 * 1000).unref();

// Nodemailer route
app.post('/send-email', async (req, res) => {
    const { name = '', email, subject = '', message } = req.body;
    if (!isValid({ name, email, subject, message })) {
        return res.status(400).send('Ongeldige invoer');
    }

    // Behind Cloudflare and NPM req.ip is NPM; from outside only Cloudflare can reach NPM
    const ip = req.get('CF-Connecting-IP') || req.ip;
    const count = sentPerIp.get(ip) || 0;
    if (count >= MAX_PER_IP || sentTotal >= MAX_TOTAL) {
        return res.status(429).send('Te veel berichten, probeer het later opnieuw');
    }
    sentPerIp.set(ip, count + 1);
    if (++sentTotal === MAX_TOTAL) console.warn('Limiet in totaal bereikt: het formulier is dicht tot het volgende uur');

    // SMTP Settings
    const transporter = nodemailer.createTransport({
        host: 'smtp.strato.com',
        port: 465,
        secure: true,
        auth: {
            user: process.env.EMAIL_USER,
            pass: process.env.EMAIL_PASS
        }
    });

    // Email configuratie
    const mailOptions = {
        from: process.env.EMAIL_USER,
        to: process.env.EMAIL_RECEIVER,
        subject: `Contactformulier: ${subject} van ${name}`,
        text: toText(message),
        replyTo: email
    };

    // Send Email
    try {
        await transporter.sendMail(mailOptions);
        res.status(200).send('Email succesvol verzonden');
    } catch (error) {
        console.error(error);
        res.status(500).send('Er ging iets mis bij het verzenden van de email');
    }
});

// Without this Express shows the stack trace on invalid JSON
app.use((err, req, res, next) => {
    if (res.headersSent) return next(err);
    if (!err.status) console.error(err);
    res.sendStatus(err.status || 500);
});

// Start server
module.exports = app.listen(PORT, () => {
    console.log(`Server is gestart op poort ${PORT}`);
});
