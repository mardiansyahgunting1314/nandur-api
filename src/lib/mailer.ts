/**
 * Antarmuka pengirim email. Belum ada layanan email yang dipasang: `buildApp` menerima `mailer`
 * dari luar, dan bila kosong, lupa kata sandi hanya berfungsi di mode demo (kode dikembalikan di jawaban).
 * Implementasi tidak boleh menulis `code` ke log.
 */
export interface Mailer {
  sendPasswordReset(to: { email: string; name: string }, code: string, expiresAt: Date): Promise<void>;
}
