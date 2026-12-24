import net from 'node:net';
import tls from 'node:tls';

export interface SmtpEmailPayload {
  host: string;
  port: number;
  secure?: boolean;
  user?: string | null;
  password?: string | null;
  from: string;
  to: string;
  subject: string;
  text: string;
}

export type SmtpSendFn = (payload: SmtpEmailPayload) => Promise<void>;

function readResponse(socket: net.Socket | tls.TLSSocket, timeoutMs = 15_000): Promise<string> {
  return new Promise((resolve, reject) => {
    let buffer = '';
    const timer = setTimeout(() => {
      cleanup();
      reject(new Error('SMTP server response timed out.'));
    }, timeoutMs);

    const onData = (chunk: Buffer) => {
      buffer += chunk.toString('utf8');
      const lines = buffer.split(/\r?\n/).filter(Boolean);
      const last = lines[lines.length - 1] ?? '';
      if (/^\d{3} /.test(last)) {
        cleanup();
        resolve(buffer.trim());
      }
    };

    const onError = (err: Error) => {
      cleanup();
      reject(err);
    };

    const cleanup = () => {
      clearTimeout(timer);
      socket.off('data', onData);
      socket.off('error', onError);
    };

    socket.on('data', onData);
    socket.on('error', onError);
  });
}

async function sendCommand(
  socket: net.Socket | tls.TLSSocket,
  cmd: string,
  expectedPrefix: string,
): Promise<string> {
  socket.write(`${cmd}\r\n`);
  const resp = await readResponse(socket);
  if (!resp.startsWith(expectedPrefix)) {
    throw new Error(`SMTP error on "${cmd.split(' ')[0]}": ${resp}`);
  }
  return resp;
}

/**
 * Lightweight zero-dependency SMTP sender supporting implicit TLS (465) and STARTTLS (587)
 * with AUTH PLAIN authentication.
 */
export async function sendSmtpEmail(payload: SmtpEmailPayload): Promise<void> {
  const useImplicitTls = payload.secure ?? payload.port === 465;
  let socket: net.Socket | tls.TLSSocket = useImplicitTls
    ? tls.connect({ host: payload.host, port: payload.port, servername: payload.host })
    : net.createConnection({ host: payload.host, port: payload.port });

  try {
    const greeting = await readResponse(socket);
    if (!greeting.startsWith('220')) {
      throw new Error(`Unexpected SMTP greeting: ${greeting}`);
    }

    const ehloResp = await sendCommand(socket, 'EHLO prism-analytics.local', '250');

    if (!useImplicitTls && /STARTTLS/i.test(ehloResp)) {
      await sendCommand(socket, 'STARTTLS', '220');
      socket = tls.connect({ socket, servername: payload.host });
      await sendCommand(socket, 'EHLO prism-analytics.local', '250');
    }

    if (payload.user && payload.password) {
      const authToken = Buffer.from(`\u0000${payload.user}\u0000${payload.password}`, 'utf8').toString('base64');
      await sendCommand(socket, `AUTH PLAIN ${authToken}`, '235');
    }

    await sendCommand(socket, `MAIL FROM:<${payload.from}>`, '250');
    const recipients = payload.to
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    for (const rcpt of recipients) {
      await sendCommand(socket, `RCPT TO:<${rcpt}>`, '250');
    }

    await sendCommand(socket, 'DATA', '354');
    const body = [
      `From: ${payload.from}`,
      `To: ${recipients.join(', ')}`,
      `Subject: ${payload.subject.replace(/[\r\n]+/g, ' ')}`,
      'MIME-Version: 1.0',
      'Content-Type: text/plain; charset=utf-8',
      '',
      payload.text.replace(/^\./gm, '..'),
      '.',
    ].join('\r\n');
    await sendCommand(socket, body, '250');

    try {
      await sendCommand(socket, 'QUIT', '221');
    } catch {
      // ignore quit errors
    }
  } finally {
    socket.destroy();
  }
}
