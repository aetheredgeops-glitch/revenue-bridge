-- Zero-R2 migration: orders.r2_key (object key in a bucket that no longer exists) becomes
-- product_file (the deliverable zip filename; bytes are served by 302-redirecting to the
-- private PRODUCT_URL_NOVA / PRODUCT_URL_STACK Worker secrets). Safe on databases created
-- from 0001_init.sql; fresh databases created from schema.sql already use product_file —
-- in that case this rename is a no-op guard via the column check below is not available in
-- plain SQL, so apply via wrangler migrations only on 0001-created databases.
ALTER TABLE orders RENAME COLUMN r2_key TO product_file;
