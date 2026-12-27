export interface StudioTemplate {
  id: string;
  name: string;
  description: string;
  code: string;
}

export const STUDIO_TEMPLATES: StudioTemplate[] = [
  {
    id: 'simple-rt',
    name: 'Simple Reaction Time (Mini)',
    description: 'Classic 5-trial reaction time demo writing real CSV output.',
    code: `define Start(p)
{
  gWin <- MakeWindow("black")
  cx <- gVideoWidth / 2
  cy <- gVideoHeight / 2

  inst <- EasyLabel("Press SPACE as quickly as possible when the white circle appears.", cx, cy - 30, gWin, 24)
  sub <- EasyLabel("Press SPACE to begin (5 trials)", cx, cy + 20, gWin, 18)
  Draw()
  WaitForKeyPress(" ")

  Hide(inst)
  Hide(sub)
  fileOut <- FileOpenWrite("data/mini-srt-" + gSubNum + ".csv")
  FilePrint(fileOut, "subnum,trial,delay_ms,rt_ms")

  fix <- EasyLabel("+", cx, cy, gWin, 42)
  stim <- Circle(cx, cy, 46, MakeColor("#4B8BFF"), 1)
  AddObject(stim, gWin)
  Hide(stim)

  trial <- 1
  while(trial <= 5)
  {
    Show(fix)
    Hide(stim)
    Draw()
    delay <- 400 + Round(RandomUniform(900))
    Wait(delay)

    Hide(fix)
    Show(stim)
    Draw()
    t0 <- GetTime()
    WaitForKeyPress(" ")
    rt <- GetTime() - t0

    FilePrint(fileOut, gSubNum + "," + trial + "," + delay + "," + rt)
    Print("Trial " + trial + ": RT = " + rt + " ms")

    Hide(stim)
    Draw()
    Wait(350)
    trial <- trial + 1
  }

  FileClose(fileOut)
  Show(inst)
  inst.text <- "Complete. Saved to data/mini-srt-" + gSubNum + ".csv"
  Draw()
  Wait(1200)
}
`,
  },
  {
    id: 'stroop-mini',
    name: 'Color Stroop Demo',
    description: 'Congruent and incongruent color words with accuracy & RT.',
    code: `define Start(p)
{
  gWin <- MakeWindow("#141517")
  cx <- gVideoWidth / 2
  cy <- gVideoHeight / 2

  header <- EasyLabel("Identify the INK color:  [1] Red   [2] Green   [3] Blue", cx, 90, gWin, 22)
  prompt <- EasyLabel("Press SPACE to start", cx, cy, gWin, 28)
  Draw()
  WaitForKeyPress(" ")

  words <- ["RED", "GREEN", "BLUE"]
  colors <- ["#EF4444", "#22C55E", "#3B82F6"]

  trials <- Shuffle(DesignFullCounterbalance([1,2,3], [1,2,3]))
  fileOut <- FileOpenWrite("data/mini-stroop-" + gSubNum + ".csv")
  FilePrint(fileOut, "subnum,trial,word,ink,congruent,resp,corr,rt")

  idx <- 1
  loop(t, trials)
  {
    wIdx <- First(t)
    cIdx <- Second(t)
    congruent <- 0
    if(wIdx == cIdx) { congruent <- 1 }

    font <- MakeFont(gPEBLBaseFont, 1, 64, MakeColor(Nth(colors, cIdx)), MakeColor("#141517"), 1)
    stim <- MakeLabel(Nth(words, wIdx), font)
    Move(stim, cx, cy)
    AddObject(stim, gWin)
    Hide(prompt)
    Draw()

    t0 <- GetTime()
    resp <- WaitForListKeyPress(["1", "2", "3"])
    rt <- GetTime() - t0
    corr <- 0
    if(ToInteger(resp) == cIdx) { corr <- 1 }

    FilePrint(fileOut, gSubNum + "," + idx + "," + wIdx + "," + cIdx + "," + congruent + "," + resp + "," + corr + "," + rt)
    Print("Trial " + idx + " | cong=" + congruent + " | corr=" + corr + " | rt=" + rt + "ms")

    RemoveObject(stim, gWin)
    Draw()
    Wait(250)
    idx <- idx + 1
  }

  FileClose(fileOut)
  Show(prompt)
  prompt.text <- "Done! Data saved."
  Draw()
  Wait(1000)
}
`,
  },
  {
    id: 'audio-visual',
    name: 'Audio & Geometry Sandbox',
    description: 'Synthesizes Web Audio sine tones alongside rotated shapes.',
    code: `define Start(p)
{
  gWin <- MakeWindow("#0F172A")
  cx <- gVideoWidth / 2
  cy <- gVideoHeight / 2

  tone <- MakeSineWave(523.25, 220, 0.35)
  title <- EasyLabel("Web Audio + Canvas 2D Stimulus Showcase", cx, 80, gWin, 28)

  colors <- ["#3B82F6", "#10B981", "#F59E0B", "#EF4444", "#8B5CF6"]
  i <- 1
  loop(c, colors)
  {
    angle <- (i - 1) * 72
    rad <- DegToRad(angle)
    x <- cx + Cos(rad) * 170
    y <- cy + Sin(rad) * 170
    ring <- Circle(x, y, 42, MakeColor(c), 1)
    AddObject(ring, gWin)
    i <- i + 1
  }

  PlayBackground(tone)
  center <- Square(cx, cy, 80, MakeColor("white"), 0)
  center.rotation <- 45
  AddObject(center, gWin)
  Draw()

  Print("Rendered 5 harmonic nodes + rotated center square.")
  WaitForAnyKeyPress()
}
`,
  },
  {
    id: 'blank',
    name: 'Blank PEBL Script',
    description: 'Clean minimal template with Start(p).',
    code: `define Start(p)
{
  gWin <- MakeWindow("black")
  lbl <- EasyLabel("Hello, PEBL Web!", gVideoWidth / 2, gVideoHeight / 2, gWin, 36)
  Draw()
  WaitForAnyKeyPress()
}
`,
  },
];
