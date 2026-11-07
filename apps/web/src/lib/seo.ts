import type { Metadata } from 'next';

export type MetaOptions = {
  title: string;
  description: string;
  canonical?: string;
  image?: string;
  type?: 'website' | 'article';
  publishedTime?: string;
  modifiedTime?: string;
};

const site = process.env.NEXT_PUBLIC_APP_URL || 'https://aria-platform.com';
const brand = 'پلتفرم یکپارچه کسب‌وکار آریا';

export function buildMeta(options: MetaOptions): Metadata {
  const { title, description, canonical = '/', image = '/og-image.png', type = 'website', publishedTime, modifiedTime } = options;
  const fullTitle = title === brand ? brand : `${title} | ${brand}`;
  const url = new URL(canonical, site).toString();
  const socialImage = new URL(image, site).toString();
  return {
    title: { absolute: fullTitle },
    description,
    applicationName: brand,
    alternates: { canonical: url, languages: { fa: url } },
    openGraph: {
      title: fullTitle,
      description,
      url,
      siteName: brand,
      locale: 'fa_IR',
      images: [{ url: socialImage, width: 1200, height: 630, alt: brand }],
      type,
      ...(type === 'article' ? { publishedTime, modifiedTime } : {}),
    },
    twitter: { card: 'summary_large_image', title: fullTitle, description, images: [socialImage] },
  };
}

export function organizationJsonLd() {
  return {
    '@context': 'https://schema.org',
    '@type': 'Organization',
    name: 'آریا',
    url: site,
    logo: new URL('/icon.svg', site).toString(),
  };
}

export function softwareApplicationJsonLd() {
  return {
    '@context': 'https://schema.org',
    '@type': 'SoftwareApplication',
    name: brand,
    operatingSystem: 'Web',
    applicationCategory: 'BusinessApplication',
    url: site,
    description: 'مدیریت، یکپارچه‌سازی و هوشمندسازی عملیات سازمان؛ با توسعهٔ مرحله‌ای متناسب با نیاز کسب‌وکار.',
  };
}
