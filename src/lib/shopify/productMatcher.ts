import { ExtractedProduct } from '@/types/product';

export function cleanNoSpace(str: string): string {
  return (str || '')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');
}

export function isGenericFlavor(flavor: string): boolean {
  const f = cleanNoSpace(flavor);
  return (
    !f ||
    f === 'nocoloroptionsingleproduct' ||
    f === 'allexistingflavorslistnotprovided' ||
    f === 'allflavors' ||
    f === 'defaulttitle' ||
    f === 'standardproduct'
  );
}

export function splitShopifyTitle(title: string): { titlePart: string; flavorPart: string } {
  if (!title) return { titlePart: '', flavorPart: '' };
  const parts = title.split(/[\u2010-\u2015\u2212\-]/);
  if (parts.length > 1) {
    return {
      titlePart: parts[0].trim(),
      flavorPart: parts.slice(1).join('-').trim(),
    };
  }
  return {
    titlePart: title.trim(),
    flavorPart: '',
  };
}

export function matchesVendor(itemVendor?: string, shopVendor?: string): boolean {
  const v1 = cleanNoSpace(itemVendor || '');
  const v2 = cleanNoSpace(shopVendor || '');
  if (!v1 || !v2) {
    return true;
  }
  if (v1 === v2 || v1.includes(v2) || v2.includes(v1)) {
    return true;
  }
  if (
    (v1.includes('levelx') || v1.includes('flavourbeast')) &&
    (v2.includes('levelx') || v2.includes('flavourbeast'))
  ) {
    return true;
  }
  return false;
}

export function matchesTitle(itemTitle: string, shopifyTitle: string): boolean {
  const cleanItem = cleanNoSpace(itemTitle);
  if (!cleanItem) return false;

  const { titlePart } = splitShopifyTitle(shopifyTitle);
  const cleanShopTitlePart = cleanNoSpace(titlePart);

  return cleanShopTitlePart === cleanItem;
}

export function matchesFlavor(
  itemFlavor: string,
  shopifyTitle: string,
  variants: any[] = []
): boolean {
  if (isGenericFlavor(itemFlavor)) {
    return true;
  }

  const cleanItemFlavor = cleanNoSpace(itemFlavor);
  if (!cleanItemFlavor) {
    return true;
  }

  const { flavorPart } = splitShopifyTitle(shopifyTitle);
  const cleanShopFlavorPart = cleanNoSpace(flavorPart);
  if (cleanShopFlavorPart && cleanShopFlavorPart === cleanItemFlavor) {
    return true;
  }

  for (const v of variants) {
    const vClean = cleanNoSpace(v.title || '');
    if (vClean && vClean === cleanItemFlavor) {
      return true;
    }
    for (const opt of v.selectedOptions || []) {
      const optClean = cleanNoSpace(opt.value || '');
      if (optClean && optClean === cleanItemFlavor) {
        return true;
      }
    }
  }

  return false;
}

export function matchesProduct(item: ExtractedProduct, shopifyNode: any): boolean {
  if (!matchesVendor(item.vendor, shopifyNode.vendor)) {
    return false;
  }

  const shopTitle = shopifyNode.title || '';
  const titleMatch = matchesTitle(item.title, shopTitle);
  if (!titleMatch) {
    return false;
  }

  const flavor = item.variant_or_flavor || '';
  const variants = shopifyNode.variants?.nodes || [];
  return matchesFlavor(flavor, shopTitle, variants);
}
