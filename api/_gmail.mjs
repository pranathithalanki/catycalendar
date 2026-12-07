import {api} from './_supabase-server.mjs';
import {gmailAccessToken} from './_google-calendar.mjs';

function header(value) {
  if (/[\r\n]/.test(value)) throw new Error('Invalid email header.');
  return value;
}

export async function sendGmail(message) {
  const token = await gmailAccessToken();
  if (!token) throw new Error('Connect Google before sending email.');
  const to = message.to?.[0];
  if (!to || message.to.length !== 1 || message.cc?.length || message.bcc?.length) {
    throw new Error('Invalid email recipient.');
  }
  const raw = [
    'To: ' + header(to),
    'Subject: =?UTF-8?B?' + Buffer.from(header(message.subject), 'utf8').toString('base64') + '?=',
    'MIME-Version: 1.0', 'Content-Type: text/plain; charset=UTF-8',
    'Content-Transfer-Encoding: base64', '', Buffer.from(message.text ?? '', 'utf8').toString('base64')
  ].join('\r\n');
  return api('https://gmail.googleapis.com/gmail/v1/users/me/messages/send', {
    method: 'POST', headers: {Authorization: 'Bearer ' + token, 'Content-Type': 'application/json'},
    body: JSON.stringify({raw: Buffer.from(raw, 'utf8').toString('base64url')})
  });
}
