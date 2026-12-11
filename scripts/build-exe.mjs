import { execSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { build } from 'esbuild';
import { rcedit } from 'rcedit';

const rootDir = process.cwd();
const buildDir = path.join(rootDir, 'build');
const distDir = path.join(rootDir, 'dist');
const releaseDir = path.join(rootDir, 'release');
const outExe = path.join(releaseDir, 'asset-platform.exe');

function walkFiles(dir, baseDir = dir) {
  const results = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...walkFiles(full, baseDir));
    } else if (entry.isFile()) {
      results.push({
        full,
        rel: path.relative(baseDir, full).replace(/\\/g, '/'),
      });
    }
  }
  return results;
}

async function main() {
  console.log('1/4 Building frontend with Vite...');
  execSync('npm run build', { stdio: 'inherit', cwd: rootDir });

  if (!fs.existsSync(path.join(distDir, 'index.html'))) {
    throw new Error('dist/index.html was not generated.');
  }

  fs.mkdirSync(buildDir, { recursive: true });
  fs.mkdirSync(releaseDir, { recursive: true });

  console.log('2/4 Bundling local server with esbuild...');
  const serverBundlePath = path.join(buildDir, 'local-server.cjs');
  await build({
    entryPoints: [path.join(rootDir, 'server', 'local-server.ts')],
    outfile: serverBundlePath,
    bundle: true,
    platform: 'node',
    target: 'node22',
    format: 'cjs',
    minify: true,
    sourcemap: false,
    logLevel: 'info',
  });

  console.log('3/4 Generating Node SEA config with embedded dist/ assets...');
  const assets = {};
  for (const file of walkFiles(distDir)) {
    assets[`dist/${file.rel}`] = `dist/${file.rel}`;
  }

  const seaConfigPath = path.join(buildDir, 'sea-config.json');
  const seaConfig = {
    main: 'build/local-server.cjs',
    output: 'release/asset-platform.exe',
    disableExperimentalSEAWarning: true,
    useCodeCache: false,
    assets,
  };
  fs.writeFileSync(seaConfigPath, JSON.stringify(seaConfig, null, 2), 'utf8');

  console.log('4/4 Building standalone Windows EXE via node --build-sea...');
  execSync(`node --build-sea "${seaConfigPath}"`, { stdio: 'inherit', cwd: rootDir });

  // Build a multi-size (16, 32, 48, 256) Windows .ico from public/app-icon.jpg (or fallback)
  const customIcon = path.join(rootDir, 'public', 'app-icon.jpg');
  const logoPng = fs.existsSync(customIcon) ? customIcon : path.join(rootDir, 'public', 'saudi-energy-logo.png');
  const iconIco = path.join(buildDir, 'app-icon.ico');
  if (fs.existsSync(logoPng)) {
    const sizes = [16, 32, 48, 256];
    const psParts = [
      'Add-Type -AssemblyName System.Drawing',
      `$src = [System.Drawing.Image]::FromFile('${logoPng.replace(/'/g, "''")}')`,
    ];
    for (const sz of sizes) {
      const outPng = path.join(buildDir, `app-icon-${sz}.png`);
      const pad = sz >= 48 ? Math.round(sz * 0.04) : 0;
      const maxDim = sz - pad * 2;
      psParts.push(
        `$bmp = New-Object System.Drawing.Bitmap ${sz}, ${sz}`,
        '$g = [System.Drawing.Graphics]::FromImage($bmp)',
        '$g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic',
        '$g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::HighQuality',
        '$g.Clear([System.Drawing.Color]::Transparent)',
        `$scale = [Math]::Min(${maxDim}.0 / $src.Width, ${maxDim}.0 / $src.Height)`,
        '$w = [int]([Math]::Round($src.Width * $scale))',
        '$h = [int]([Math]::Round($src.Height * $scale))',
        `$x = [int]((${sz} - $w) / 2)`,
        `$y = [int]((${sz} - $h) / 2)`,
        '$g.DrawImage($src, $x, $y, $w, $h)',
        `$bmp.Save('${outPng.replace(/'/g, "''")}', [System.Drawing.Imaging.ImageFormat]::Png)`,
        '$g.Dispose(); $bmp.Dispose()'
      );
    }
    psParts.push('$src.Dispose()');
    execSync(`powershell -NoProfile -Command "${psParts.join('; ')}"`, { stdio: 'inherit' });

    const pngBuffers = sizes.map((sz) => ({
      sz,
      buf: fs.readFileSync(path.join(buildDir, `app-icon-${sz}.png`)),
    }));
    const headerSize = 6 + 16 * pngBuffers.length;
    const icoHeader = Buffer.alloc(headerSize);
    icoHeader.writeUInt16LE(0, 0);
    icoHeader.writeUInt16LE(1, 2);
    icoHeader.writeUInt16LE(pngBuffers.length, 4);

    let offset = headerSize;
    pngBuffers.forEach(({ sz, buf }, idx) => {
      const entryOffset = 6 + idx * 16;
      icoHeader.writeUInt8(sz === 256 ? 0 : sz, entryOffset);
      icoHeader.writeUInt8(sz === 256 ? 0 : sz, entryOffset + 1);
      icoHeader.writeUInt8(0, entryOffset + 2);
      icoHeader.writeUInt8(0, entryOffset + 3);
      icoHeader.writeUInt16LE(1, entryOffset + 4);
      icoHeader.writeUInt16LE(32, entryOffset + 6);
      icoHeader.writeUInt32LE(buf.length, entryOffset + 8);
      icoHeader.writeUInt32LE(offset, entryOffset + 12);
      offset += buf.length;
    });

    fs.writeFileSync(iconIco, Buffer.concat([icoHeader, ...pngBuffers.map((p) => p.buf)]));

    await rcedit(outExe, {
      icon: iconIco,
      'version-string': {
        ProductName: 'منصة متابعة فواتير الصيانة والطوارئ',
        FileDescription: 'منصة متابعة فواتير الصيانة والطوارئ',
      },
    });
    console.log('5/6 Embedded multi-size platform icon into EXE.');
  }

  // Switch PE Subsystem from Console (3) to Windows GUI (2) so no black console window appears.
  const exeBuf = fs.readFileSync(outExe);
  const peOffset = exeBuf.readUInt32LE(0x3c);
  if (exeBuf.toString('ascii', peOffset, peOffset + 4) === 'PE\0\0') {
    const subsystemOffset = peOffset + 24 + 68;
    const currentSubsystem = exeBuf.readUInt16LE(subsystemOffset);
    if (currentSubsystem === 3) {
      exeBuf.writeUInt16LE(2, subsystemOffset);
      for (let attempt = 0; attempt < 10; attempt++) {
        try {
          fs.writeFileSync(outExe, exeBuf);
          break;
        } catch (err) {
          if (err?.code === 'EBUSY' && attempt < 9) {
            await new Promise((r) => setTimeout(r, 300));
            continue;
          }
          throw err;
        }
      }
      console.log('6/6 Switched PE subsystem to Windows GUI (no console window).');
    }
  }

  const exampleConfigPath = path.join(releaseDir, 'server-config.example.json');
  fs.writeFileSync(
    exampleConfigPath,
    JSON.stringify(
      {
        port: 3001,
        cloudApiBase: 'https://filejump.com/api/v1',
        cloudToken: '',
        baseFolder: 'Invoice Tracker - Asset Receiving',
        connectedUser: '',
        firebaseServiceAccountJson: '',
      },
      null,
      2
    ),
    'utf8'
  );

  const sizeMb = (fs.statSync(outExe).size / (1024 * 1024)).toFixed(1);
  console.log(`\n✅ Standalone EXE built successfully: ${outExe} (${sizeMb} MB)`);
}

main().catch((err) => {
  console.error('❌ Build failed:', err);
  process.exit(1);
});
