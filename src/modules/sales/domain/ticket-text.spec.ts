import {
  normalizeTicketFooter,
  normalizeTicketText,
  ticketTextProblem,
} from './ticket-text.js';

describe('datos del ticket (design §2.2, §5.4)', () => {
  it('normalizeTicketText: trim y cadena vacía → null', () => {
    expect(normalizeTicketText('  Abarrotes Demo ')).toBe('Abarrotes Demo');
    expect(normalizeTicketText('   ')).toBeNull();
    expect(normalizeTicketText('')).toBeNull();
    expect(normalizeTicketText(null)).toBeNull();
    expect(normalizeTicketText(undefined)).toBeNull();
  });

  it('normalizeTicketFooter: \\r\\n → \\n, trim y vacío → null', () => {
    expect(normalizeTicketFooter('¡Gracias!\r\nVuelva pronto\r\n')).toBe(
      '¡Gracias!\nVuelva pronto',
    );
    expect(normalizeTicketFooter('\r\n')).toBeNull();
  });

  it('nombre comercial: hasta 80 caracteres (acentos cuentan como uno)', () => {
    expect(ticketTextProblem('tradeName', 'á'.repeat(80))).toBeNull();
    expect(ticketTextProblem('tradeName', 'a'.repeat(81))).toMatch(/80/);
    expect(ticketTextProblem('tradeName', null)).toBeNull();
  });

  it('pie: hasta 300 caracteres y 5 renglones', () => {
    expect(ticketTextProblem('footer', 'x'.repeat(300))).toBeNull();
    expect(ticketTextProblem('footer', 'x'.repeat(301))).toMatch(/300/);
    expect(ticketTextProblem('footer', 'a\nb\nc\nd\ne')).toBeNull();
    expect(ticketTextProblem('footer', 'a\nb\nc\nd\ne\nf')).toMatch(
      /5 renglones/,
    );
  });

  it('dirección: hasta 200 caracteres', () => {
    expect(ticketTextProblem('address', 'x'.repeat(200))).toBeNull();
    expect(ticketTextProblem('address', 'x'.repeat(201))).toMatch(/200/);
  });

  it('teléfono: ^[0-9 +()-]{1,20}$', () => {
    expect(ticketTextProblem('phone', '+52 (55) 1234-5678')).toBeNull();
    expect(ticketTextProblem('phone', '5'.repeat(20))).toBeNull();
    expect(ticketTextProblem('phone', '5'.repeat(21))).not.toBeNull();
    expect(ticketTextProblem('phone', '55 1234 ext 5')).not.toBeNull();
  });
});
