import "./globals.css";

export const metadata = {
  title: "MainStreetOffer Demo",
  description: "ARV lookup test tool",
};

export default function RootLayout({ children }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
