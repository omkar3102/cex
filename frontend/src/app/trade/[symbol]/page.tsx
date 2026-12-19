import { notFound } from "next/navigation";
import { TradingTerminal } from "@/components/trading/terminal";
import { markets } from "@/components/trading/demo-data";

export function generateStaticParams() {
  return markets.map(({ slug }) => ({ symbol: slug }));
}

export default async function TradePage({ params }: { params: Promise<{ symbol: string }> }) {
  const { symbol } = await params;
  const slug = symbol.toUpperCase();
  if (!/^[A-Z0-9]+-[A-Z0-9]+$/.test(slug)) notFound();
  return <TradingTerminal key={slug} slug={slug}/>;
}
