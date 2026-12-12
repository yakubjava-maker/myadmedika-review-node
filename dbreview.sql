CREATE TABLE IF NOT EXISTS app_reviews (
    id SERIAL PRIMARY KEY,
    review_key TEXT UNIQUE NOT NULL,
    tanggal TIMESTAMPTZ NOT NULL,
    pengguna TEXT,
    rating INT NOT NULL,
    ulasan TEXT,
    platform TEXT NOT NULL,
    kategori TEXT NOT NULL CHECK (kategori IN ('IT', 'NON IT')),
    created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_reviews_tanggal ON app_reviews (tanggal);
CREATE INDEX IF NOT EXISTS idx_reviews_kategori ON app_reviews (kategori);