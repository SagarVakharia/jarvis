import './globals.css';

export const metadata = {
  title: 'Jarvis Local — 127.0.0.1',
  description: 'Local-only AI assistant with Safety Gateway, Podman jail, and encrypted memory.',
};

export default function RootLayout({ children }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
