"use client";

import { useState, useEffect, useCallback, useRef, useMemo } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { toast } from "sonner";
import { useCSRF, withCSRFHeaders } from "@/hooks/use-csrf";
import {
  Search,
  Loader2,
  AlertCircle,
  Package,
  Star,
  Circle,
  Link2,
  Zap,
  ChevronRight,
} from "lucide-react";
import type { ProductLink } from "@/types/product-links";

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

interface ExternalProductInfo {
  externalId: string;
  externalVariantId?: string;
  title: string;
  variantTitle?: string;
  sku?: string;
  hasVariations?: boolean;
}

interface ProductMapDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  integrationId: string;
  externalProduct?: ExternalProductInfo;
  onMapped?: (productLink: ProductLink) => void;
  /**
   * The INTEGRATION's name. When given, the title names the store the mapping
   * will be created in (§ P2-B3-1R, MS-3-16).
   */
  storeName?: string;
}

interface InternalProduct {
  id: number;
  name: string;
  baseName?: string;
  variant?: string;
  currentQuantity: number;
  totalQuantity?: number;
}

interface ExternalVariation {
  id: number | string;
  sku?: string;
  price?: number;
  variantTitle?: string;
  attributes?: Array<{ name: string; option: string }>;
}

type SuggestionType = "sku" | "name";

interface SuggestedProduct extends InternalProduct {
  matchType: SuggestionType;
}

// ---------------------------------------------------------------------------
// Debounce hook (300ms per Amendment 6)
// ---------------------------------------------------------------------------

function useDebounce<T>(value: T, delay: number): T {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setDebounced(value), delay);
    return () => clearTimeout(timer);
  }, [value, delay]);
  return debounced;
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function deduplicateProducts(products: InternalProduct[]): InternalProduct[] {
  const seen = new Set<number>();
  return products.filter((p) => {
    if (seen.has(p.id)) return false;
    seen.add(p.id);
    return true;
  });
}

function formatVariationLabel(variation: ExternalVariation): string {
  // Prefer the server-computed variantTitle (available from the variations endpoint)
  if (variation.variantTitle) return variation.variantTitle;
  // Fall back to raw attribute options
  if (variation.attributes && variation.attributes.length > 0) {
    return variation.attributes.map((a) => a.option).join(" / ");
  }
  return variation.sku || `Variation #${variation.id}`;
}

// ---------------------------------------------------------------------------
// Component
// ---------------------------------------------------------------------------

export function ProductMapDialog({
  open,
  onOpenChange,
  integrationId,
  externalProduct,
  onMapped,
  storeName,
}: ProductMapDialogProps) {
  const [searchQuery, setSearchQuery] = useState("");
  const debouncedQuery = useDebounce(searchQuery, 300);
  const [mappingProductId, setMappingProductId] = useState<number | null>(null);
  const [mappingError, setMappingError] = useState<string | null>(null);
  const [selectedVariation, setSelectedVariation] =
    useState<ExternalVariation | null>(null);
  const [showVariationStep, setShowVariationStep] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const { token: csrfToken, isLoading: csrfLoading } = useCSRF();
  const queryClient = useQueryClient();

  // Proactive mode: when no externalProduct is passed, the user first picks
  // an external (WC) product, then maps it to an internal product.
  const isProactiveMode = !externalProduct;
  const [proactiveSearch, setProactiveSearch] = useState("");
  const debouncedProactiveSearch = useDebounce(proactiveSearch, 300);
  const [proactiveSelected, setProactiveSelected] =
    useState<ExternalProductInfo | null>(null);

  // Effective external product: either from props or from proactive selection
  const effectiveExternal = externalProduct || proactiveSelected;

  // Determine if we need the variation selection step
  const needsVariationStep =
    effectiveExternal?.hasVariations && !effectiveExternal?.externalVariantId;

  // Reset state only when the dialog opens. The needsVariationStep is NOT in
  // the dependency array because changing it (e.g., by selecting a proactive
  // product with variations) must not trigger a reset.
  useEffect(() => {
    if (open) {
      setSearchQuery("");
      setProactiveSearch("");
      setProactiveSelected(null);
      setMappingProductId(null);
      setMappingError(null);
      setSelectedVariation(null);
      setShowVariationStep(!!needsVariationStep);
      setTimeout(() => inputRef.current?.focus(), 100);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  // Proactive mode: search WC products via the integration's search endpoint
  const { data: wcSearchResults, isFetching: wcSearchFetching } = useQuery({
    queryKey: ["wc-product-search", integrationId, debouncedProactiveSearch],
    queryFn: async () => {
      if (!debouncedProactiveSearch.trim()) return { products: [] };
      const res = await fetch(
        `/api/integrations/${integrationId}/search-products?q=${encodeURIComponent(debouncedProactiveSearch)}`
      );
      if (!res.ok) throw new Error("Search failed");
      return res.json() as Promise<{
        products: Array<{
          externalId: string;
          title: string;
          sku?: string;
          price?: number;
          hasVariations?: boolean;
          type?: string;
        }>;
      }>;
    },
    enabled: open && isProactiveMode && !proactiveSelected && debouncedProactiveSearch.trim().length > 0,
    staleTime: 30_000,
  });

  // Resolved external product info (after variation selection if needed)
  const resolvedExternal = useMemo(() => {
    if (!effectiveExternal) return null;
    if (selectedVariation) {
      return {
        externalId: effectiveExternal.externalId,
        externalVariantId: String(selectedVariation.id),
        title: effectiveExternal.title,
        variantTitle: formatVariationLabel(selectedVariation),
        sku: selectedVariation.sku || effectiveExternal.sku,
      };
    }
    return {
      externalId: effectiveExternal.externalId,
      externalVariantId: effectiveExternal.externalVariantId,
      title: effectiveExternal.title,
      variantTitle: effectiveExternal.variantTitle,
      sku: effectiveExternal.sku,
    };
  }, [effectiveExternal, selectedVariation]);

  // -----------------------------------------------------------------------
  // Load existing mappings for this integration so internal products that are
  // already linked here show a "Mapped" badge and are dimmed. They stay
  // selectable: the server allows several links per internal product (its
  // unique key is integration + external product + variant) and never refused
  // a second one, so a store product renamed to a NEW variation id maps to the
  // same internal product (prod fixes 2026-12-07, F-3′; P1-12 disabled them).
  // -----------------------------------------------------------------------
  const { data: existingMappings } = useQuery({
    queryKey: ["product-map-existing", integrationId],
    queryFn: async () => {
      const res = await fetch(
        `/api/admin/product-mappings?integrationId=${integrationId}&pageSize=500`
      );
      if (!res.ok) return { mappings: [] };
      return res.json() as Promise<{
        mappings: Array<{ id: string; internalProductId: number }>;
      }>;
    },
    enabled: open,
    staleTime: 60_000,
  });

  const mappedProductIds = useMemo<Set<number>>(() => {
    return new Set(
      (existingMappings?.mappings ?? []).map((m) => m.internalProductId)
    );
  }, [existingMappings]);

  // -----------------------------------------------------------------------
  // Fetch variations for variable products (lazy-load per Amendment 2)
  // -----------------------------------------------------------------------
  const {
    data: variationsData,
    isFetching: variationsLoading,
    error: variationsError,
  } = useQuery({
    queryKey: [
      "product-variations",
      integrationId,
      effectiveExternal?.externalId,
    ],
    queryFn: async () => {
      const extId = effectiveExternal?.externalId;
      if (!extId) throw new Error("No external product ID");
      const res = await fetch(
        `/api/integrations/${integrationId}/search-products/${extId}/variations`
      );
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.error || "Failed to fetch variations");
      }
      // The endpoint returns ExternalProductSearchResult[], not ExternalVariation[].
      // Transform to the shape the dialog expects.
      const data = await res.json() as {
        variations: Array<{
          externalId?: string;
          externalVariantId?: string;
          title?: string;
          variantTitle?: string;
          sku?: string;
          price?: number;
          attributes?: Array<{ name: string; option: string }>;
        }>;
      };
      return {
        variations: data.variations.map((v): ExternalVariation => ({
          id: v.externalVariantId || v.externalId || "",
          sku: v.sku,
          price: v.price,
          variantTitle: v.variantTitle,
          attributes: v.attributes,
        })),
      };
    },
    enabled: open && showVariationStep && !!effectiveExternal?.externalId,
    staleTime: 60_000,
  });

  // -----------------------------------------------------------------------
  // Auto-suggest: search by SKU
  // -----------------------------------------------------------------------
  const skuSearch = resolvedExternal?.sku?.trim() || "";
  const { data: skuResults, isFetching: skuFetching } = useQuery({
    queryKey: ["product-map-sku-suggest", skuSearch],
    queryFn: async () => {
      if (!skuSearch) return { products: [] };
      const params = new URLSearchParams({
        search: skuSearch,
        pageSize: "5",
        page: "1",
      });
      const res = await fetch(`/api/products?${params}`);
      if (!res.ok) throw new Error("Search failed");
      return res.json() as Promise<{ products: InternalProduct[] }>;
    },
    enabled: open && !showVariationStep && skuSearch.length > 0,
    staleTime: 30_000,
  });

  // -----------------------------------------------------------------------
  // Auto-suggest: search by first word of title
  // -----------------------------------------------------------------------
  const titleFirstWord = useMemo(() => {
    if (!resolvedExternal?.title) return "";
    return resolvedExternal.title.split(/\s+/)[0] || "";
  }, [resolvedExternal?.title]);

  const { data: titleResults, isFetching: titleFetching } = useQuery({
    queryKey: ["product-map-title-suggest", titleFirstWord],
    queryFn: async () => {
      if (!titleFirstWord) return { products: [] };
      const params = new URLSearchParams({
        search: titleFirstWord,
        pageSize: "5",
        page: "1",
      });
      const res = await fetch(`/api/products?${params}`);
      if (!res.ok) throw new Error("Search failed");
      return res.json() as Promise<{ products: InternalProduct[] }>;
    },
    enabled:
      open &&
      !showVariationStep &&
      titleFirstWord.length > 0 &&
      titleFirstWord.toLowerCase() !== skuSearch.toLowerCase(),
    staleTime: 30_000,
  });

  // -----------------------------------------------------------------------
  // Merge and deduplicate suggestions
  // -----------------------------------------------------------------------
  const suggestions = useMemo<SuggestedProduct[]>(() => {
    if (showVariationStep) return [];
    const skuMatches: SuggestedProduct[] = (skuResults?.products || []).map(
      (p) => ({ ...p, matchType: "sku" as SuggestionType })
    );
    const nameMatches: SuggestedProduct[] = (titleResults?.products || []).map(
      (p) => ({ ...p, matchType: "name" as SuggestionType })
    );

    // Deduplicate: SKU matches take priority
    const seen = new Set<number>();
    const merged: SuggestedProduct[] = [];
    for (const item of skuMatches) {
      if (!seen.has(item.id)) {
        seen.add(item.id);
        merged.push(item);
      }
    }
    for (const item of nameMatches) {
      if (!seen.has(item.id)) {
        seen.add(item.id);
        merged.push(item);
      }
    }
    return merged;
  }, [skuResults, titleResults, showVariationStep]);

  const suggestionsLoading = skuFetching || titleFetching;

  // Check for single SKU match (Quick Map)
  const singleSkuMatch = useMemo(() => {
    const skuMatches = suggestions.filter((s) => s.matchType === "sku");
    return skuMatches.length === 1 ? skuMatches[0] : null;
  }, [suggestions]);

  // -----------------------------------------------------------------------
  // Manual search
  // -----------------------------------------------------------------------
  const { data: searchResults, isFetching: searchFetching } = useQuery({
    queryKey: ["product-map-search", debouncedQuery],
    queryFn: async () => {
      if (!debouncedQuery.trim()) return { products: [] };
      const params = new URLSearchParams({
        search: debouncedQuery,
        pageSize: "10",
        page: "1",
      });
      const res = await fetch(`/api/products?${params}`);
      if (!res.ok) throw new Error("Search failed");
      return res.json() as Promise<{ products: InternalProduct[] }>;
    },
    enabled: open && !showVariationStep && debouncedQuery.trim().length > 0,
    staleTime: 30_000,
  });

  const manualResults = useMemo(() => {
    return deduplicateProducts(searchResults?.products || []);
  }, [searchResults]);

  // -----------------------------------------------------------------------
  // Create mapping
  // -----------------------------------------------------------------------
  const handleMap = useCallback(
    async (internalProductId: number) => {
      if (!resolvedExternal || !csrfToken) return;

      setMappingProductId(internalProductId);
      setMappingError(null);

      try {
        const response = await fetch(
          `/api/products/${internalProductId}/links`,
          {
            method: "POST",
            headers: withCSRFHeaders(
              { "Content-Type": "application/json" },
              csrfToken
            ),
            body: JSON.stringify({
              integrationId,
              externalProductId: resolvedExternal.externalId,
              externalVariantId: resolvedExternal.externalVariantId,
              externalSku: resolvedExternal.sku,
              externalTitle: resolvedExternal.title,
            }),
          }
        );

        if (!response.ok) {
          const data = await response.json().catch(() => ({}));

          if (response.status === 409) {
            setMappingError(
              "This external product is already mapped. Remove the existing mapping first."
            );
            return;
          }

          throw new Error(data.error || "Failed to create mapping");
        }

        const productLink = await response.json();
        // The new link makes its internal product "Mapped" on this store: the
        // cached mapped-product list is stale, so the badges re-read on the next
        // open instead of waiting out its 60s staleTime (FR1, PF-CR-5).
        queryClient.invalidateQueries({ queryKey: ["product-map-existing", integrationId] });
        toast.success("Product mapped successfully");
        onOpenChange(false);
        onMapped?.(productLink);
      } catch (error) {
        const message =
          error instanceof Error ? error.message : "Failed to create mapping";
        setMappingError(message);
        toast.error(message);
      } finally {
        setMappingProductId(null);
      }
    },
    [resolvedExternal, csrfToken, integrationId, queryClient, onOpenChange, onMapped]
  );

  // -----------------------------------------------------------------------
  // Handle variation selection
  // -----------------------------------------------------------------------
  const handleSelectVariation = useCallback(
    (variation: ExternalVariation) => {
      setSelectedVariation(variation);
      setShowVariationStep(false);
      setTimeout(() => inputRef.current?.focus(), 100);
    },
    []
  );

  // -----------------------------------------------------------------------
  // Render helpers
  // -----------------------------------------------------------------------

  const showManualEmpty =
    debouncedQuery.trim().length > 0 &&
    !searchFetching &&
    manualResults.length === 0;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Link2 className="h-5 w-5 text-primary" />
            {storeName ? `Map a product from ${storeName}` : "Map External Product"}
          </DialogTitle>
          <DialogDescription>
            Link an external product to an internal inventory product
          </DialogDescription>
        </DialogHeader>

        {/* Proactive mode: Step 1 — search WC products */}
        {isProactiveMode && !proactiveSelected && (
          <div className="space-y-3">
            <div className="flex items-center gap-2 text-sm font-medium">
              <Search className="h-4 w-4 text-primary" />
              Step 1: Search WooCommerce Products
            </div>
            <div className="relative">
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
              <Input
                ref={inputRef}
                value={proactiveSearch}
                onChange={(e) => setProactiveSearch(e.target.value)}
                placeholder="Search by product name or SKU..."
                className="pl-9"
              />
              {wcSearchFetching && (
                <Loader2 className="absolute right-3 top-1/2 -translate-y-1/2 h-4 w-4 animate-spin text-muted-foreground" />
              )}
            </div>
            <div className="max-h-60 overflow-y-auto space-y-1.5">
              {wcSearchFetching && !wcSearchResults?.products?.length && (
                <div className="space-y-2 py-1">
                  {[1, 2, 3].map((i) => (
                    <Skeleton key={i} className="h-12 w-full rounded-lg" />
                  ))}
                </div>
              )}
              {!wcSearchFetching &&
                debouncedProactiveSearch.trim() &&
                (!wcSearchResults?.products || wcSearchResults.products.length === 0) && (
                  <p className="py-4 text-center text-sm text-muted-foreground">
                    No products found for &ldquo;{debouncedProactiveSearch}&rdquo;
                  </p>
                )}
              {/* Filter WC results client-side by title/SKU match.
                  WC search is full-text (hits descriptions, tags, etc.) which
                  surfaces irrelevant products. Title filter keeps it useful. */}
              {(wcSearchResults?.products || [])
                .filter((product) => {
                  const q = debouncedProactiveSearch.toLowerCase();
                  const title = (product.title || "").toLowerCase();
                  const sku = (product.sku || "").toLowerCase();
                  return title.includes(q) || sku.includes(q);
                })
                .map((product) => (
                <button
                  key={product.externalId}
                  onClick={() => {
                    setProactiveSelected({
                      externalId: product.externalId,
                      title: product.title,
                      sku: product.sku,
                      hasVariations: product.hasVariations,
                    });
                    setShowVariationStep(!!product.hasVariations);
                  }}
                  className="flex w-full items-start gap-3 rounded-lg border border-border/60 bg-background px-3 py-2.5 text-left transition-colors hover:bg-muted/30 hover:border-primary/30"
                >
                  <div className="min-w-0 flex-1">
                    <p className="text-sm font-medium">{product.title}</p>
                    <div className="flex items-center gap-2 flex-wrap text-xs text-muted-foreground mt-0.5">
                      {product.sku && <span>SKU: {product.sku}</span>}
                      {product.type && (
                        <Badge variant="secondary" className="text-[10px] px-1.5 py-0">
                          {product.type}
                        </Badge>
                      )}
                      {product.hasVariations && (
                        <Badge variant="outline" className="text-[10px] px-1.5 py-0">
                          Has variations
                        </Badge>
                      )}
                    </div>
                  </div>
                  <ChevronRight className="h-4 w-4 text-muted-foreground shrink-0 mt-1" />
                </button>
              ))}
              {!debouncedProactiveSearch.trim() && !wcSearchFetching && (
                <p className="py-4 text-center text-sm text-muted-foreground">
                  Search WooCommerce products by name or SKU
                </p>
              )}
            </div>
          </div>
        )}

        {/* External product info (from props or proactive selection) */}
        {effectiveExternal && (
          <Card className="p-4 bg-muted/30 border-border/50">
            <div className="flex items-start gap-3">
              <Package className="h-5 w-5 mt-0.5 text-muted-foreground shrink-0" />
              <div className="min-w-0 flex-1">
                <p className="text-sm font-medium leading-tight">
                  {resolvedExternal?.title || effectiveExternal.title}
                </p>
                {(resolvedExternal?.sku || effectiveExternal.sku) && (
                  <p className="text-xs text-muted-foreground mt-0.5">
                    SKU: {resolvedExternal?.sku || effectiveExternal.sku}
                  </p>
                )}
                {(resolvedExternal?.variantTitle ||
                  effectiveExternal.variantTitle) && (
                  <p className="text-xs text-muted-foreground mt-0.5">
                    Variant:{" "}
                    {resolvedExternal?.variantTitle ||
                      effectiveExternal.variantTitle}
                  </p>
                )}
              </div>
              {isProactiveMode && proactiveSelected && (
                <Button
                  variant="ghost"
                  size="sm"
                  className="text-xs h-7"
                  onClick={() => {
                    setProactiveSelected(null);
                    setSelectedVariation(null);
                    setShowVariationStep(false);
                    setSearchQuery("");
                  }}
                >
                  Change
                </Button>
              )}
            </div>
          </Card>
        )}

        {/* Variation selection step */}
        {showVariationStep && effectiveExternal && (
          <div className="space-y-3">
            <div className="flex items-center gap-2 text-sm font-medium text-foreground">
              <ChevronRight className="h-4 w-4 text-primary" />
              Select Variant
            </div>

            {variationsLoading && (
              <div className="space-y-2">
                {[1, 2, 3].map((i) => (
                  <Skeleton key={i} className="h-12 w-full rounded-lg" />
                ))}
              </div>
            )}

            {variationsError && (
              <div className="flex items-center gap-2 rounded-lg border border-destructive/30 bg-destructive/5 p-3 text-sm text-destructive">
                <AlertCircle className="h-4 w-4 shrink-0" />
                <span>
                  {variationsError instanceof Error
                    ? variationsError.message
                    : "Failed to load variations"}
                </span>
              </div>
            )}

            {variationsData?.variations &&
              variationsData.variations.length === 0 && (
                <p className="text-sm text-muted-foreground py-2">
                  No variations found for this product.
                </p>
              )}

            {variationsData?.variations &&
              variationsData.variations.length > 0 && (
                <div className="space-y-1.5 max-h-48 overflow-y-auto">
                  {variationsData.variations.map((v) => (
                    <button
                      key={v.id}
                      onClick={() => handleSelectVariation(v)}
                      className="flex w-full items-center justify-between rounded-lg border border-border/60 bg-background px-3 py-2.5 text-left text-sm transition-colors hover:bg-muted/50 hover:border-primary/30"
                    >
                      <div className="min-w-0 flex-1">
                        <p className="font-medium">
                          {effectiveExternal?.title}
                          {formatVariationLabel(v) && (
                            <span className="text-muted-foreground font-normal">
                              {" "}— {formatVariationLabel(v)}
                            </span>
                          )}
                        </p>
                        <div className="flex items-center gap-2 text-xs text-muted-foreground mt-0.5">
                          <span>ID: {v.id}</span>
                          {v.sku && <span>SKU: {v.sku}</span>}
                        </div>
                      </div>
                      {v.price != null && (
                        <span className="text-xs text-muted-foreground ml-2 shrink-0">
                          ${Number(v.price).toFixed(2)}
                        </span>
                      )}
                    </button>
                  ))}
                </div>
              )}
          </div>
        )}

        {/* Mapping error */}
        {mappingError && (
          <div className="flex items-center gap-2 rounded-lg border border-destructive/30 bg-destructive/5 p-3 text-sm text-destructive">
            <AlertCircle className="h-4 w-4 shrink-0" />
            <span>{mappingError}</span>
          </div>
        )}

        {/* Suggestions + search (hidden during variation step) */}
        {!showVariationStep && effectiveExternal && (
          <div className="space-y-4">
            {/* Suggested matches */}
            {externalProduct &&
              (suggestions.length > 0 || suggestionsLoading) && (
                <div className="space-y-2">
                  <p className="text-xs font-medium uppercase tracking-wider text-muted-foreground">
                    Suggested Matches
                  </p>

                  {suggestionsLoading && (
                    <div className="space-y-2">
                      {[1, 2].map((i) => (
                        <Skeleton
                          key={i}
                          className="h-12 w-full rounded-lg"
                        />
                      ))}
                    </div>
                  )}

                  {!suggestionsLoading && (
                    <div className="space-y-1.5">
                      {/* Quick Map for single SKU match — an already-mapped
                          product shows here too, badged and dimmed (F-3′) */}
                      {singleSkuMatch && (
                        <div className="rounded-lg border-2 border-primary/40 bg-primary/5 p-3">
                          <div className="flex items-center justify-between gap-2">
                            <div
                              className={`flex items-center gap-2 min-w-0 flex-1 ${
                                mappedProductIds.has(singleSkuMatch.id) ? "opacity-60" : ""
                              }`}
                            >
                              <Zap className="h-4 w-4 text-primary shrink-0" />
                              <div className="min-w-0">
                                <div className="flex items-center gap-1.5">
                                  <p className="text-sm font-medium truncate">
                                    {singleSkuMatch.name}
                                  </p>
                                  {mappedProductIds.has(singleSkuMatch.id) && (
                                    <MappedBadge />
                                  )}
                                </div>
                                <p className="text-xs text-muted-foreground">
                                  {singleSkuMatch.totalQuantity ??
                                    singleSkuMatch.currentQuantity}{" "}
                                  units
                                </p>
                              </div>
                            </div>
                            <Button
                              size="sm"
                              onClick={() => handleMap(singleSkuMatch.id)}
                              disabled={
                                mappingProductId !== null || csrfLoading
                              }
                            >
                              {mappingProductId === singleSkuMatch.id ? (
                                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                              ) : (
                                "Quick Map"
                              )}
                            </Button>
                          </div>
                        </div>
                      )}

                      {/* Other suggestions */}
                      {suggestions
                        .filter((s) => s.id !== singleSkuMatch?.id)
                        .map((product) => (
                          <ProductRow
                            key={product.id}
                            product={product}
                            badge={
                              product.matchType === "sku" ? (
                                <Badge
                                  variant="default"
                                  className="text-[10px] px-1.5 py-0"
                                >
                                  <Star className="h-2.5 w-2.5 mr-0.5" />
                                  SKU match
                                </Badge>
                              ) : (
                                <Badge
                                  variant="secondary"
                                  className="text-[10px] px-1.5 py-0"
                                >
                                  <Circle className="h-2.5 w-2.5 mr-0.5" />
                                  Name match
                                </Badge>
                              )
                            }
                            isMapping={mappingProductId === product.id}
                            disabled={mappingProductId !== null || csrfLoading}
                            isAlreadyMapped={mappedProductIds.has(product.id)}
                            onMap={() => handleMap(product.id)}
                          />
                        ))}
                    </div>
                  )}
                </div>
              )}

            {/* Manual search */}
            <div className="space-y-2">
              <p className="text-xs font-medium uppercase tracking-wider text-muted-foreground">
                Search Internal Products
              </p>
              <div className="relative">
                <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
                <Input
                  ref={inputRef}
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Search products..."
                  className="pl-9"
                />
                {searchFetching && (
                  <Loader2 className="absolute right-3 top-1/2 -translate-y-1/2 h-4 w-4 animate-spin text-muted-foreground" />
                )}
              </div>

              {/* Results */}
              <div className="max-h-48 overflow-y-auto">
                {searchFetching && manualResults.length === 0 && (
                  <div className="space-y-2 py-1">
                    {[1, 2, 3].map((i) => (
                      <Skeleton key={i} className="h-12 w-full rounded-lg" />
                    ))}
                  </div>
                )}

                {showManualEmpty && (
                  <p className="py-4 text-center text-sm text-muted-foreground">
                    No products found for &ldquo;{debouncedQuery}&rdquo;
                  </p>
                )}

                {manualResults.length > 0 && (
                  <div className="space-y-1.5">
                    {manualResults.map((product) => (
                      <ProductRow
                        key={product.id}
                        product={product}
                        isMapping={mappingProductId === product.id}
                        disabled={mappingProductId !== null || csrfLoading}
                        isAlreadyMapped={mappedProductIds.has(product.id)}
                        onMap={() => handleMap(product.id)}
                      />
                    ))}
                  </div>
                )}

                {!debouncedQuery.trim() && !searchFetching && (
                  <p className="py-4 text-center text-sm text-muted-foreground">
                    Type to search your inventory products
                  </p>
                )}
              </div>
            </div>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

// ---------------------------------------------------------------------------
// Product row sub-component
// ---------------------------------------------------------------------------

function ProductRow({
  product,
  badge,
  isMapping,
  disabled,
  isAlreadyMapped,
  onMap,
}: {
  product: InternalProduct;
  badge?: React.ReactNode;
  isMapping: boolean;
  disabled: boolean;
  isAlreadyMapped?: boolean;
  onMap: () => void;
}) {
  const quantity = product.totalQuantity ?? product.currentQuantity;

  // An already-mapped product is dimmed (its text only) and badged, but its
  // button stays enabled and reads "Map This" like every row (F-3′, Kris K-2).
  return (
    <div className="flex items-center justify-between gap-2 rounded-lg border border-border/60 bg-background px-3 py-2 transition-colors hover:bg-muted/30">
      <div
        className={`flex items-center gap-2 min-w-0 flex-1 ${
          isAlreadyMapped ? "opacity-60" : ""
        }`}
      >
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5">
            <p className="text-sm font-medium truncate">{product.name}</p>
            {badge}
            {isAlreadyMapped && <MappedBadge />}
          </div>
          <p className="text-xs text-muted-foreground">{quantity} units</p>
        </div>
      </div>
      <Button
        variant="outline"
        size="sm"
        onClick={onMap}
        disabled={disabled}
        className="shrink-0"
        title={
          isAlreadyMapped ? "This product is already mapped" : undefined
        }
      >
        {isMapping ? (
          <Loader2 className="h-3.5 w-3.5 animate-spin" />
        ) : (
          "Map This"
        )}
      </Button>
    </div>
  );
}

/** The "already linked on this integration" badge (a row and the Quick Map card). */
function MappedBadge() {
  return (
    <Badge variant="secondary" className="text-[10px] px-1.5 py-0 shrink-0">
      <Link2 className="h-2.5 w-2.5 mr-0.5" />
      Mapped
    </Badge>
  );
}
