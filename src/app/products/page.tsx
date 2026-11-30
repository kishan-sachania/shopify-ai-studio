'use client';

import { useState, useMemo, useEffect, Suspense } from 'react';
import { useSearchParams } from 'next/navigation';
import Link from 'next/link';
import { FileSpreadsheet, Loader2 } from 'lucide-react';
import { useLocalStorageProducts } from '@/hooks/useLocalStorageProducts';
import { usePagination } from '@/hooks/usePagination';
import { useShopifyPush } from '@/hooks/useShopifyPush';
import { useAuth } from '@/context/AuthContext';
import { ProductTable } from '@/components/products/ProductTable';
import { ProductFilterBar } from '@/components/products/ProductFilterBar';
import { ProductEditDrawer } from '@/components/products/ProductEditDrawer';
import { Pagination } from '@/components/common/Pagination';
import { ExtractedProduct, ProductPushStatus } from '@/types/product';

function getFilterQueryString(search: string, status: string) {
  const params = new URLSearchParams();
  if (search.trim()) params.set('search', search.trim());
  if (status && status !== 'ALL') params.set('status', status);
  const qs = params.toString();
  return qs ? `?${qs}` : '';
}

function ProductsContent() {
  const {
    products,
    isLoaded,
    updateProduct,
    updateProductStatus,
    clearAllProducts,
  } = useLocalStorageProducts();

  const searchParams = useSearchParams();
  const { workspaceId: authWsId } = useAuth();
  const [isVerifying, setIsVerifying] = useState(false);

  const [searchQuery, setSearchQuery] = useState(() => {
    const fromUrl = searchParams.get('search') || searchParams.get('q');
    if (fromUrl !== null) return fromUrl;
    if (typeof window !== 'undefined') {
      try {
        const saved = sessionStorage.getItem('products_search_filter');
        if (saved) return saved;
      } catch {}
    }
    return '';
  });

  const [statusFilter, setStatusFilter] = useState<ProductPushStatus | 'ALL'>(() => {
    const fromUrl = searchParams.get('status');
    if (fromUrl) return fromUrl as ProductPushStatus | 'ALL';
    if (typeof window !== 'undefined') {
      try {
        const saved = sessionStorage.getItem('products_status_filter');
        if (saved) return saved as ProductPushStatus | 'ALL';
      } catch {}
    }
    return 'ALL';
  });

  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [editingProduct, setEditingProduct] = useState<ExtractedProduct | null>(null);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    try {
      sessionStorage.setItem('products_search_filter', searchQuery);
      sessionStorage.setItem('products_status_filter', statusFilter);
    } catch {}

    const qs = getFilterQueryString(searchQuery, statusFilter);
    const newUrl = `${window.location.pathname}${qs}`;
    window.history.replaceState(null, '', newUrl);
  }, [searchQuery, statusFilter]);

  useEffect(() => {
    const urlSearch = searchParams.get('search') || searchParams.get('q') || '';
    const urlStatus = (searchParams.get('status') as ProductPushStatus | 'ALL') || 'ALL';
    if (urlSearch !== searchQuery) setSearchQuery(urlSearch);
    if (urlStatus !== statusFilter) setStatusFilter(urlStatus);
  }, [searchParams]);

  const handleVerifySync = async () => {
    const wsId = authWsId || (typeof window !== 'undefined' ? localStorage.getItem('active_workspace_id') : null);
    if (!wsId) return;

    setIsVerifying(true);
    try {
      const res = await fetch('/api/shopify/verify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ workspaceId: wsId }),
      });
      if (res.ok) {
        const data = await res.json();
        if (Array.isArray(data.products)) {
          data.products.forEach((p: ExtractedProduct) => {
            updateProduct(p.id, p);
          });
        }
      }
    } catch (err) {
      console.error('Failed to verify Shopify sync:', err);
    } finally {
      setIsVerifying(false);
    }
  };

  const { isPushing, progress, currentTitle, pushSingleProduct, pushBatch } = useShopifyPush({
    onProductPushed: (productId, success, details) => {
      updateProductStatus(
        productId,
        success ? 'PUSHED' : 'ERROR',
        details
      );
    },
  });

  const filteredProducts = useMemo(() => {
    return products.filter((p) => {
      const matchesStatus = statusFilter === 'ALL' || p.status === statusFilter;
      if (!matchesStatus) return false;

      if (!searchQuery.trim()) return true;
      const q = searchQuery.toLowerCase();
      return (
        p.title.toLowerCase().includes(q) ||
        (p.variant_or_flavor && p.variant_or_flavor.toLowerCase().includes(q)) ||
        (p.vendor && p.vendor.toLowerCase().includes(q)) ||
        (p.tags && p.tags.some((t) => t.toLowerCase().includes(q)))
      );
    });
  }, [products, statusFilter, searchQuery]);

  const filterQuery = useMemo(
    () => getFilterQueryString(searchQuery, statusFilter),
    [searchQuery, statusFilter]
  );

  const editingIndex = editingProduct ? filteredProducts.findIndex((p) => p.id === editingProduct.id) : -1;
  const hasPrevEdit = editingIndex > 0;
  const hasNextEdit = editingIndex >= 0 && editingIndex < filteredProducts.length - 1;

  const handlePrevEdit = () => {
    if (hasPrevEdit) setEditingProduct(filteredProducts[editingIndex - 1]);
  };

  const handleNextEdit = () => {
    if (hasNextEdit) setEditingProduct(filteredProducts[editingIndex + 1]);
  };

  const {
    currentPage,
    pageSize,
    totalPages,
    totalItems,
    paginatedItems,
    goToPage,
    changePageSize,
  } = usePagination({ items: filteredProducts, initialPageSize: 10 });

  const handleToggleSelect = (id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const handleToggleSelectAll = () => {
    const pageIds = paginatedItems.map((p) => p.id);
    const allSelected = pageIds.every((id) => selectedIds.has(id));

    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (allSelected) {
        pageIds.forEach((id) => next.delete(id));
      } else {
        pageIds.forEach((id) => next.add(id));
      }
      return next;
    });
  };

  const handlePushSelected = async () => {
    const selectedItems = products.filter((p) => selectedIds.has(p.id));
    if (selectedItems.length === 0) return;
    await pushBatch(selectedItems);
    setSelectedIds(new Set());
  };

  const handleResetSelected = () => {
    selectedIds.forEach((id) => {
      updateProductStatus(id, 'READY', { errors: [] });
    });
    setSelectedIds(new Set());
  };

  const handlePushSingle = async (item: ExtractedProduct) => {
    await pushSingleProduct(item);
  };

  if (!isLoaded) {
    return (
      <div className="flex h-64 items-center justify-center">
        <Loader2 className="h-8 w-8 animate-spin text-emerald-600" />
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-slate-900">Products Catalog</h1>
          <p className="text-sm text-slate-500 mt-1">
            Review staged products from localStorage, edit metadata, and push directly to Shopify.
          </p>
        </div>

        <Link
          href="/extract"
          className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold rounded-lg bg-emerald-600 text-white hover:bg-emerald-700 shadow-sm transition self-start"
        >
          <FileSpreadsheet className="h-4 w-4" />
          Extract More Products
        </Link>
      </div>

      {isPushing && (
        <div className="p-4 rounded-xl border border-emerald-200 bg-emerald-50 text-emerald-900 space-y-2 shadow-sm animate-pulse">
          <div className="flex items-center justify-between text-xs font-semibold">
            <span>
              Pushing {progress.current} of {progress.total}: {currentTitle}
            </span>
            <span>
              ✅ {progress.success} succeeded &nbsp;|&nbsp; ❌ {progress.failed} failed
            </span>
          </div>
          <div className="w-full bg-emerald-200 h-2 rounded-full overflow-hidden">
            <div
              className="bg-emerald-600 h-full transition-all duration-300"
              style={{
                width: `${(progress.current / Math.max(1, progress.total)) * 100}%`,
              }}
            />
          </div>
        </div>
      )}

      <ProductFilterBar
        searchQuery={searchQuery}
        onSearchChange={setSearchQuery}
        statusFilter={statusFilter}
        onStatusFilterChange={setStatusFilter}
        selectedCount={selectedIds.size}
        onPushSelected={handlePushSelected}
        onResetSelected={handleResetSelected}
        onClearAll={clearAllProducts}
        isPushing={isPushing}
        onVerifySync={handleVerifySync}
        isVerifying={isVerifying}
      />

      <ProductTable
        products={paginatedItems}
        selectedIds={selectedIds}
        onToggleSelect={handleToggleSelect}
        onToggleSelectAll={handleToggleSelectAll}
        onEditProduct={setEditingProduct}
        onPushProduct={handlePushSingle}
        isPushing={isPushing}
        filterQuery={filterQuery}
      />

      {totalItems > 0 && (
        <Pagination
          currentPage={currentPage}
          totalPages={totalPages}
          totalItems={totalItems}
          pageSize={pageSize}
          onPageChange={goToPage}
          onPageSizeChange={changePageSize}
        />
      )}

      <ProductEditDrawer
        product={editingProduct}
        isOpen={Boolean(editingProduct)}
        onClose={() => setEditingProduct(null)}
        onSave={(updated) => updateProduct(updated.id, updated)}
        onPrev={handlePrevEdit}
        onNext={handleNextEdit}
        hasPrev={hasPrevEdit}
        hasNext={hasNextEdit}
      />
    </div>
  );
}

export default function ProductsPage() {
  return (
    <Suspense
      fallback={
        <div className="flex h-64 items-center justify-center">
          <Loader2 className="h-8 w-8 animate-spin text-emerald-600" />
        </div>
      }
    >
      <ProductsContent />
    </Suspense>
  );
}
