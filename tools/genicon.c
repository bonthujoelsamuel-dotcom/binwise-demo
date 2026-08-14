/*
 * genicon.c — Generates the BinWise app icons as PNG files.
 *
 * BinWise icon design: a rounded slate-900 tile with a trash can whose body
 * carries three color bands (blue = recycling, green = compost, dark = garbage).
 * The maskable variant uses a full-bleed background so OS masks can crop safely.
 *
 * Build (no external deps beyond zlib):
 *   gcc tools/genicon.c -lz -o tools/genicon
 *   ./tools/genicon            (writes PNGs into ./icons)
 *
 * Output:
 *   icons/icon-32.png          favicon
 *   icons/icon-192.png         PWA icon
 *   icons/icon-512.png         PWA icon
 *   icons/maskable-512.png     PWA maskable icon (full bleed)
 *   icons/apple-touch-icon.png iOS home-screen icon (full bleed)
 */

#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <math.h>
#include <zlib.h>

/* ---------- minimal PNG writer ---------- */

static void put_u32(unsigned char *p, unsigned long v) {
    p[0] = (unsigned char)(v >> 24);
    p[1] = (unsigned char)(v >> 16);
    p[2] = (unsigned char)(v >> 8);
    p[3] = (unsigned char)v;
}

static void chunk(FILE *f, const char *type, const unsigned char *data, unsigned long len) {
    unsigned char hdr[8];
    unsigned long crc;
    put_u32(hdr, len);
    memcpy(hdr + 4, type, 4);
    fwrite(hdr, 1, 8, f);
    if (len) fwrite(data, 1, len, f);
    crc = crc32(0L, Z_NULL, 0);
    crc = crc32(crc, (const Bytef *)type, 4);
    if (len) crc = crc32(crc, (const Bytef *)data, len);
    put_u32(hdr, crc);
    fwrite(hdr, 1, 4, f);
}

/* pixels: RGBA, top-to-bottom rows */
static int write_png(const char *path, int w, int h, const unsigned char *pixels) {
    FILE *f = fopen(path, "wb");
    unsigned char sig[8] = {0x89, 'P', 'N', 'G', '\r', '\n', 0x1a, '\n'};
    unsigned char ihdr[13];
    unsigned char *raw, *comp;
    uLongf comp_len;
    int row, ok = 1;

    if (!f) { perror(path); return 0; }

    raw = (unsigned char *)malloc((size_t)w * 4 + 1);
    if (!raw) { fclose(f); return 0; }

    fwrite(sig, 1, 8, f);
    put_u32(ihdr, (unsigned long)w);
    put_u32(ihdr + 4, (unsigned long)h);
    ihdr[8] = 8;            /* bit depth */
    ihdr[9] = 6;            /* color type: RGBA */
    ihdr[10] = 0;
    ihdr[11] = 0;
    ihdr[12] = 0;
    chunk(f, "IHDR", ihdr, 13);

    /* IDAT: each scanline prefixed with filter byte 0, zlib-compressed */
    comp_len = compressBound((uLong)w * 4 * h + h);
    comp = (unsigned char *)malloc(comp_len);
    {
        unsigned char *dst = (unsigned char *)malloc((size_t)w * 4 * h + h);
        unsigned long dst_len = 0;
        if (!dst) { ok = 0; }
        for (row = 0; ok && row < h; row++) {
            dst[dst_len++] = 0; /* filter: None */
            memcpy(dst + dst_len, pixels + (size_t)row * w * 4, (size_t)w * 4);
            dst_len += (unsigned long)w * 4;
        }
        if (ok) {
            if (compress2(comp, &comp_len, dst, dst_len, 9) != Z_OK) ok = 0;
        }
        free(dst);
    }
    if (ok) chunk(f, "IDAT", comp, comp_len);
    chunk(f, "IEND", NULL, 0);

    free(comp);
    free(raw);
    fclose(f);
    return ok;
}

/* ---------- drawing ---------- */

typedef struct { unsigned char r, g, b, a; } RGBA;

static int inside_round_rect(double x, double y, double cx, double cy,
                             double hw, double hh, double r) {
    double dx = fabs(x - cx) - (hw - r);
    double dy = fabs(y - cy) - (hh - r);
    if (dx < 0) dx = 0;
    if (dy < 0) dy = 0;
    return (dx * dx + dy * dy) <= (r * r);
}

/*
 * Paints the BinWise glyph at (x, y) on a canvas of logical size 1.0.
 * Colors are picked from the palette; alpha handled by caller.
 */
static void paint_glyph(RGBA *px, int w, int h, const RGBA *palette, double scale, double offx, double offy) {
    double ox = offx + 0.5 * (1.0 - scale);  /* scale artwork around center */
    double oy = offy + 0.5 * (1.0 - scale);

    /* --- trash can lid --- */
    for (int y = 0; y < h; y++) {
        for (int x = 0; x < w; x++) {
            double fx = (double)x / w, fy = (double)y / h;
            double cx = (fx - ox) / scale, cy = (fy - oy) / scale;
            double can_cx = 0.5;
            double lid_y0 = 0.400, lid_y1 = 0.438;
            double hw = 0.290, r = 0.018;

            /* rounded lid */
            if (inside_round_rect(cx, cy, can_cx, (lid_y0 + lid_y1) / 2, hw, (lid_y1 - lid_y0) / 2, r)) {
                px[y * w + x] = palette[3]; /* slate-300 lid */
                continue;
            }
            /* handle on top of lid */
            if (cy >= 0.372 && cy <= 0.400 && fabs(cx - can_cx) <= 0.085) {
                px[y * w + x] = palette[4]; /* slate-400 handle */
                continue;
            }
            /* can body */
            if (cy >= lid_y1 && cy <= 0.780) {
                double bhw = 0.250;
                if (fabs(cx - can_cx) <= bhw) {
                    px[y * w + x] = palette[5]; /* slate-50 body */
                    /* three color bands */
                    double band_h = (0.780 - lid_y1) / 3.0;
                    int band = (int)((cy - lid_y1) / band_h);
                    if (band < 3) {
                        double in_band = (cy - lid_y1) - band * band_h;
                        if (in_band > 0.012 && in_band < band_h - 0.012 &&
                            fabs(cx - can_cx) <= bhw - 0.025) {
                            px[y * w + x] = palette[band]; /* blue, green, slate-800 */
                        }
                    }
                }
            }
        }
    }
}

/* rounded-tile icon: transparent corners, artwork scaled to 92% */
static void render_icon(const char *path, int size, int full_bleed) {
    RGBA *px = (RGBA *)calloc((size_t)size * size, sizeof(RGBA));
    RGBA bg   = {0x0f, 0x17, 0x2a, 0xff}; /* slate-900 */
    RGBA blue = {0x3b, 0x82, 0xf6, 0xff}; /* blue-500  */
    RGBA green= {0x22, 0xc5, 0x5e, 0xff}; /* green-500 */
    RGBA dark = {0x1e, 0x29, 0x3b, 0xff}; /* slate-800 */
    RGBA lid  = {0xcb, 0xd5, 0xe1, 0xff}; /* slate-300 */
    RGBA handle={0x94, 0xa3, 0xb8, 0xff}; /* slate-400 */
    RGBA body = {0xf8, 0xfa, 0xfc, 0xff}; /* slate-50  */
    RGBA palette[6] = {blue, green, dark, lid, handle, body};
    double radius = full_bleed ? 0.0 : 0.22;
    double scale = full_bleed ? 0.80 : 0.92;
    double offx = 0.5;
    double offy = 0.5;

    for (int y = 0; y < size; y++) {
        for (int x = 0; x < size; x++) {
            double fx = (double)x / size, fy = (double)y / size;
            int bg_on = full_bleed || inside_round_rect(fx, fy, 0.5, 0.5, 0.5, 0.5, radius);
            if (!bg_on) continue; /* transparent corner */
            px[y * size + x] = bg;
        }
    }
    paint_glyph(px, size, size, palette, scale, offx, offy);

    printf("writing %s (%dx%d)\n", path, size, size);
    if (!write_png(path, size, size, (unsigned char *)px)) {
        fprintf(stderr, "FAILED: %s\n", path);
        exit(1);
    }
    free(px);
}

int main(void) {
    /* 3-band glyph needs a minimum size to be legible; 32px favicon still works */
    render_icon("icons/icon-32.png", 32, 0);
    render_icon("icons/icon-192.png", 192, 0);
    render_icon("icons/icon-512.png", 512, 0);
    render_icon("icons/maskable-512.png", 512, 1);
    render_icon("icons/apple-touch-icon.png", 180, 1);
    printf("done.\n");
    return 0;
}
