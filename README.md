# Review copies for #176: the Short in three voices, and the demo in the picked one

Not published anywhere yet.

- `a.mp4`, `b.mp4`, `c.mp4`: the same Short with three synthetic narrators. The owner picked A (#179).
- `demo-16x9.mp4`: the demo in narrator A's voice, English captions. `demo-16x9.zh.mp4`: the same voice, Chinese captions and
  title cards. `frames-demo/` holds the full-size frames that were checked.
- `voice/` holds each take as the model spoke it (24 kHz). `a-june.wav` is the picked one: clone it for another text, because a
  designed voice changes with every text and seed. `demo-june.wav` is that clone speaking the demo.

The voices were designed from text descriptions with MOSS-VoiceGenerator; the demo clones the picked take with Qwen3-TTS Base
(both Apache-2.0). No real person's voice was copied. Every key on screen is fake. Descriptions, seeds and scripts:
`scripts/promo/` on main.
