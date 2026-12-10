const nodemailer = require('nodemailer');
const { NODEMAILER_USER, NODEMAILER_PASSWORD } = require('./env');
const { createNodemailerOptions } = require('./nodemailerOptions');

console.log('Configurando Nodemailer para SMTP Gmail...');

const transporter = nodemailer.createTransport(createNodemailerOptions(NODEMAILER_USER, NODEMAILER_PASSWORD));

// Verificacion SMTP opcional:
// transporter.verify((error) => {
//   if (error) {
//     console.log('Verificacion SMTP opcional fallo:', error.message);
//   } else {
//     console.log('Servidor SMTP configurado correctamente');
//   }
// });

module.exports = transporter;
