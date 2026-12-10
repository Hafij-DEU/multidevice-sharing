// SPDX-License-Identifier: Apache-2.0
#ifndef MESHDROP_DESK_LAYOUT_H
#define MESHDROP_DESK_LAYOUT_H

#include <stdbool.h>
#include <stddef.h>
#include <SDL2/SDL.h>

enum { MAX_APPS = 1200 };

struct app_entry {
    char package[201];
    char label[81];
    int state;
    bool icon_checked;
    SDL_Texture *icon;
};

struct layout {
    int w, h;
    int grouped_count, rail_apps, visible, matched;
    int matches[MAX_APPS];
    SDL_Rect grid, title;
    int columns;
    SDL_Rect search, tools;
    int first_row, dock_offset, active;
};

int meshdrop_desk_inset(int width, int height);
int meshdrop_desk_top_inset(int width, int height);
SDL_Rect meshdrop_desk_control(SDL_Rect tools, bool grouped, int index);
struct layout meshdrop_desk_layout(int width, int height, const struct app_entry *apps, size_t count,
    bool picker_open, bool grouped_window, bool custom_frame, bool searching, const char *query, int first_row, int dock_offset, int active);
SDL_Rect meshdrop_desk_tile(SDL_Rect grid, int columns, int index, bool search);

#endif
