import AccountingEntryDetailView from '@/components/financial/accounting/AccountingEntryDetailView';

export const metadata = { title: 'سند روزنامه', robots: { index: false, follow: false } };

export default async function FinancialEntryPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <AccountingEntryDetailView entryId={id} />;
}
