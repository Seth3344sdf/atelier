/**
 * Photographs used on the public pages. Every one is CC0 1.0 (public domain dedication),
 * found through Openverse and hosted by StockSnap; the licence was read from Openverse's
 * record for each image. CC0 needs no credit, but we give it anyway on /credits.
 */
export interface MarketingPhoto {
  slug: string;
  src: string;
  title: string;
  creator: string;
  page: string;
  openverseId: string;
}

export const PHOTOS = [
  { slug: "loaf", src: "/photos/loaf.jpg", title: "Baking Bread", creator: "Igor Trepeshchenok", page: "https://stocksnap.io/photo/baking-bread-XXNL0MZLOR", openverseId: "8a5e52b1-d400-47eb-a255-501f577251ab" },
  { slug: "pastry", src: "/photos/pastry.jpg", title: "Bread Pastry", creator: "Tohm Brigitte", page: "https://stocksnap.io/photo/bread-pastry-JFROFZ8F64", openverseId: "27b616de-7421-432f-8a69-37635b29ca30" },
  { slug: "baguette", src: "/photos/baguette.jpg", title: "Bread Baguette", creator: "Krzysztof Puszczyński", page: "https://stocksnap.io/photo/bread-baguette-9J9OUZYDZ3", openverseId: "575253be-c1ae-465f-912d-d13b04a84f92" },
  { slug: "candle-jar", src: "/photos/candle-jar.jpg", title: "Candle Table", creator: "Christian Mackie", page: "https://stocksnap.io/photo/candle-table-OEYUISMDPN", openverseId: "f3b6f645-ae16-43be-b7ec-94d76ae89bc2" },
  { slug: "votive", src: "/photos/votive.jpg", title: "Candle Room", creator: "Matt Bango", page: "https://stocksnap.io/photo/candle-room-H9O0VTTYGQ", openverseId: "4fe5d8e9-059c-40f0-a5e3-c9c417ac7ca8" },
  { slug: "coffee", src: "/photos/coffee.jpg", title: "Wood Table", creator: "Mikesh Kaos", page: "https://stocksnap.io/photo/wood-table-L68XFXNW0F", openverseId: "64a085e8-2bae-4426-ba48-4c4f7889ef32" },
  { slug: "patio", src: "/photos/patio.jpg", title: "Tables Chairs", creator: "Leeroy", page: "https://stocksnap.io/photo/tables-chairs-P15VNVN9KB", openverseId: "68023f35-57ad-4915-aad8-ac9b5f91fc39" },
  { slug: "sunlit-chairs", src: "/photos/sunlit-chairs.jpg", title: "Table Chairs", creator: "Nirzar Pangarkar", page: "https://stocksnap.io/photo/table-chairs-8I3JW46YVU", openverseId: "5c2dbd0d-1487-4b29-97d8-700fcc4672b1" },
  { slug: "shell", src: "/photos/shell.jpg", title: "Seashell Beach", creator: "Adrianna Calvo", page: "https://stocksnap.io/photo/seashell-beach-T5TB6VX5PG", openverseId: "856866f9-cdaa-430a-a7de-386b396b61ce" },
  { slug: "seascape", src: "/photos/seascape.jpg", title: "Beach Sand", creator: "Ben Warren", page: "https://stocksnap.io/photo/beach-sand-MAL3ZLU54C", openverseId: "984a24e2-1aa5-4e01-96c7-0d3c2eae926e" },
  { slug: "dune-path", src: "/photos/dune-path.jpg", title: "Beach Sand", creator: "Aaron Burden", page: "https://stocksnap.io/photo/beach-sand-VR4V2BQROC", openverseId: "8c161bea-6109-4130-9086-eea48ca639c2" },
  { slug: "rye", src: "/photos/rye.jpg", title: "Bread Grains", creator: "Pawel Kadysz", page: "https://stocksnap.io/photo/bread-grains-JWIWR3ZV0O", openverseId: "0d08a9d5-855e-4cdd-bc7c-4bc6bc08b371" },
] as const satisfies readonly MarketingPhoto[];

export type PhotoSlug = (typeof PHOTOS)[number]["slug"];

export function photo(slug: PhotoSlug): MarketingPhoto {
  return PHOTOS.find((p) => p.slug === slug)!;
}
