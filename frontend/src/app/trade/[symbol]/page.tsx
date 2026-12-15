import { notFound } from "next/navigation";
import { TradingTerminal } from "@/components/trading/terminal";
import { markets } from "@/components/trading/demo-data";

export function generateStaticParams() {
  return markets.map(({ slug }) => ({ symbol: slug }));
}

export default async function TradePage({ params }: { params: Promise<{ symbol: string }> }) {
  const { symbol } = await params;
  const market = markets.find(({ slug }) => slug === symbol.toUpperCase());
  if (!market) notFound();
  return <TradingTerminal key={market.slug} market={market} />;
}
