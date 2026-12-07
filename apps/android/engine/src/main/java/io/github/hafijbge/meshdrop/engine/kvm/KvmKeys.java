package io.github.hafijbge.meshdrop.engine.kvm;

/**
 * The PC's keys (Linux evdev codes, as libei and the input lane carry them) as Android key codes,
 * and the modifier bits of a KVM key event ("m": 1 Shift, 2 Ctrl, 4 Alt, 8 Meta, 16 Caps Lock)
 * as an Android meta state. Plain numbers so the engine stays free of Android imports.
 */
public final class KvmKeys {
    private KvmKeys() {}

    public static final int MOD_SHIFT = 1, MOD_CTRL = 2, MOD_ALT = 4, MOD_META = 8, MOD_CAPS = 16;

    // android.view.KeyEvent meta bits
    private static final int META_SHIFT_ON = 0x1, META_SHIFT_LEFT_ON = 0x40;
    private static final int META_ALT_ON = 0x2, META_ALT_LEFT_ON = 0x10;
    private static final int META_CTRL_ON = 0x1000, META_CTRL_LEFT_ON = 0x2000;
    private static final int META_META_ON = 0x10000, META_META_LEFT_ON = 0x20000;
    private static final int META_CAPS_LOCK_ON = 0x100000;

    // a few android.view.KeyEvent codes the callers test for
    public static final int KEYCODE_BACK = 4, KEYCODE_HOME = 3, KEYCODE_APP_SWITCH = 187;
    public static final int KEYCODE_DEL = 67, KEYCODE_FORWARD_DEL = 112, KEYCODE_ENTER = 66, KEYCODE_TAB = 61;
    public static final int KEYCODE_ESCAPE = 111;
    public static final int KEYCODE_VOLUME_UP = 24, KEYCODE_VOLUME_DOWN = 25, KEYCODE_VOLUME_MUTE = 164;
    public static final int KEYCODE_MEDIA_PLAY_PAUSE = 85, KEYCODE_MEDIA_NEXT = 87, KEYCODE_MEDIA_PREVIOUS = 88;

    private static final int[] TABLE = new int[256];

    static {
        int[][] pairs = {
            {1, 111}, // Esc
            {2, 8}, {3, 9}, {4, 10}, {5, 11}, {6, 12}, {7, 13}, {8, 14}, {9, 15}, {10, 16}, {11, 7},
            {12, 69}, {13, 70}, {14, 67}, {15, 61},
            {16, 45}, {17, 51}, {18, 33}, {19, 46}, {20, 48}, {21, 53}, {22, 49}, {23, 37}, {24, 43}, {25, 44},
            {26, 71}, {27, 72}, {28, 66}, {29, 113},
            {30, 29}, {31, 47}, {32, 32}, {33, 34}, {34, 35}, {35, 36}, {36, 38}, {37, 39}, {38, 40},
            {39, 74}, {40, 75}, {41, 68}, {42, 59}, {43, 73},
            {44, 54}, {45, 52}, {46, 31}, {47, 50}, {48, 30}, {49, 42}, {50, 41},
            {51, 55}, {52, 56}, {53, 76}, {54, 60}, {55, 155}, {56, 57}, {57, 62}, {58, 115},
            {59, 131}, {60, 132}, {61, 133}, {62, 134}, {63, 135}, {64, 136}, {65, 137}, {66, 138}, {67, 139}, {68, 140},
            {69, 143}, {70, 116},
            {71, 151}, {72, 152}, {73, 153}, {74, 156}, {75, 148}, {76, 149}, {77, 150}, {78, 157},
            {79, 145}, {80, 146}, {81, 147}, {82, 144}, {83, 158},
            {86, 73}, {87, 141}, {88, 142},
            {96, 160}, {97, 114}, {98, 154}, {99, 120}, {100, 58},
            {102, 122}, {103, 19}, {104, 92}, {105, 21}, {106, 22}, {107, 123}, {108, 20}, {109, 93},
            {110, 124}, {111, 112}, {113, 164}, {114, 25}, {115, 24}, {116, 26}, {119, 121},
            {125, 117}, {126, 118}, {127, 82},
            {158, 4}, {163, 87}, {164, 85}, {165, 88}, {166, 86}, {172, 3},
            {224, 220}, {225, 221},
        };
        for (int[] p : pairs) TABLE[p[0]] = p[1];
    }

    /** The Android key code for an evdev code, or 0 when there is none. */
    public static int android(int evdev) {
        return evdev >= 0 && evdev < TABLE.length ? TABLE[evdev] : 0;
    }

    /** The Android meta state for the lane's modifier bits. */
    public static int meta(int m) {
        int s = 0;
        if ((m & MOD_SHIFT) != 0) s |= META_SHIFT_ON | META_SHIFT_LEFT_ON;
        if ((m & MOD_CTRL) != 0) s |= META_CTRL_ON | META_CTRL_LEFT_ON;
        if ((m & MOD_ALT) != 0) s |= META_ALT_ON | META_ALT_LEFT_ON;
        if ((m & MOD_META) != 0) s |= META_META_ON | META_META_LEFT_ON;
        if ((m & MOD_CAPS) != 0) s |= META_CAPS_LOCK_ON;
        return s;
    }

    /** True for a modifier key itself (Shift, Ctrl, Alt, Meta, Caps Lock): nothing to type. */
    public static boolean isModifier(int evdev) {
        return evdev == 29 || evdev == 42 || evdev == 54 || evdev == 56 || evdev == 58 || evdev == 97 || evdev == 100 || evdev == 125 || evdev == 126;
    }
}
