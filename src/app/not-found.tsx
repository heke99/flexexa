import Link from "next/link";

export default function NotFound() {
  return (
    <main id="main" className="wrap section">
      <h1>Sidan finns inte</h1>
      <Link className="button primary" href="/">Till startsidan</Link>
    </main>
  );
}
