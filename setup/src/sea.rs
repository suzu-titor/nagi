//! Paints the sky and the sea with the graphics card, and then the words over them.

use crate::{
    ink::Ink,
    sky,
    view::{HEIGHT, HORIZON, View, WIDTH},
};
use windows::{
    Win32::{
        Foundation::{DXGI_STATUS_OCCLUDED, HMODULE, HWND},
        Graphics::{
            Direct3D::*,
            Direct3D11::*,
            Dxgi::{Common::*, *},
            Gdi::{GetDC, GetDeviceCaps, ReleaseDC, VREFRESH},
            Imaging::*,
        },
        System::Com::{CLSCTX_INPROC_SERVER, CoCreateInstance},
    },
    core::{Interface, Result},
};

pub const FORMAT: DXGI_FORMAT = DXGI_FORMAT_B8G8R8A8_UNORM;
/// The upper half is the cloud's shade, the lower half its thickness. From assets/sky/bank.webp.
const BANK: &[u8] = include_bytes!("../art/bank.jpg");
const MOON: u32 = 192;

/// As it stands in sea.hlsl.
#[repr(C)]
struct Moment {
    size: [f32; 2],
    scale: f32,
    horizon: f32,
    time: f32,
    wind: f32,
    stars: f32,
    moon: f32,
    sky: [[f32; 4]; 5],
    glow: [f32; 4],
    bank: [f32; 4],
    moon_at: [f32; 4],
    light: [f32; 4],
    rings: [[f32; 4]; 8],
}

pub struct Sea {
    device: ID3D11Device,
    context: ID3D11DeviceContext,
    corners: ID3D11VertexShader,
    paint: ID3D11PixelShader,
    moment: ID3D11Buffer,
    colours: ID3D11Texture2D,
    maps: [Option<ID3D11ShaderResourceView>; 3],
    soft: ID3D11SamplerState,
    chain: Option<IDXGISwapChain1>,
    pub ink: Ink,
    /// How many of the screen's own pictures go by to each of ours. About sixty a second are
    /// plenty for water, and fewer without a graphics card.
    pub each: u32,
    slow: bool,
}

/// The cloud as shade and thickness, two bytes a pixel.
fn cloud() -> Result<(u32, u32, Vec<u8>)> {
    unsafe {
        let pictures: IWICImagingFactory =
            CoCreateInstance(&CLSID_WICImagingFactory, None, CLSCTX_INPROC_SERVER)?;
        let stream = pictures.CreateStream()?;
        stream.InitializeFromMemory(BANK)?;
        let read = pictures.CreateDecoderFromStream(
            &stream,
            std::ptr::null(),
            WICDecodeMetadataCacheOnDemand,
        )?;
        let grey = WICConvertBitmapSource(&GUID_WICPixelFormat8bppGray, &read.GetFrame(0)?)?;
        let (mut width, mut whole) = (0, 0);
        grey.GetSize(&mut width, &mut whole)?;
        let mut all = vec![0; (width * whole) as usize];
        grey.CopyPixels(std::ptr::null(), width, &mut all)?;
        let (shade, thickness) = all.split_at(all.len() / 2);
        let both = shade.iter().zip(thickness).flat_map(|(s, t)| [*s, *t]);
        Ok((width, whole / 2, both.collect()))
    }
}

impl Sea {
    pub fn new() -> Result<Self> {
        let make = |kind| unsafe {
            let (mut device, mut context) = (None, None);
            D3D11CreateDevice(
                None,
                kind,
                HMODULE::default(),
                D3D11_CREATE_DEVICE_BGRA_SUPPORT,
                Some(&[
                    D3D_FEATURE_LEVEL_11_0,
                    D3D_FEATURE_LEVEL_10_1,
                    D3D_FEATURE_LEVEL_10_0,
                ]),
                D3D11_SDK_VERSION,
                Some(&mut device),
                None,
                Some(&mut context),
            )?;
            Ok::<_, windows::core::Error>((device.unwrap(), context.unwrap()))
        };
        let (made, slow) = match make(D3D_DRIVER_TYPE_HARDWARE) {
            Ok(made) => (made, false),
            Err(_) => (make(D3D_DRIVER_TYPE_WARP)?, true),
        };
        let (device, context) = made;
        unsafe {
            let (mut corners, mut paint) = (None, None);
            let code = include_bytes!(concat!(env!("OUT_DIR"), "/corners.cso"));
            device.CreateVertexShader(code, None, Some(&mut corners))?;
            let code = include_bytes!(concat!(env!("OUT_DIR"), "/paint.cso"));
            device.CreatePixelShader(code, None, Some(&mut paint))?;
            let mut moment = None;
            device.CreateBuffer(
                &D3D11_BUFFER_DESC {
                    ByteWidth: size_of::<Moment>() as u32,
                    Usage: D3D11_USAGE_DEFAULT,
                    BindFlags: D3D11_BIND_CONSTANT_BUFFER.0 as u32,
                    ..Default::default()
                },
                None,
                Some(&mut moment),
            )?;
            let mut soft = None;
            device.CreateSamplerState(
                &D3D11_SAMPLER_DESC {
                    Filter: D3D11_FILTER_MIN_MAG_MIP_LINEAR,
                    AddressU: D3D11_TEXTURE_ADDRESS_CLAMP,
                    AddressV: D3D11_TEXTURE_ADDRESS_CLAMP,
                    AddressW: D3D11_TEXTURE_ADDRESS_CLAMP,
                    MaxLOD: D3D11_FLOAT32_MAX,
                    ..Default::default()
                },
                Some(&mut soft),
            )?;
            let map = |width, height, format, bytes: &[u8], each: u32| {
                let small = height > 1;
                let mut made = None;
                let mut bind = D3D11_BIND_SHADER_RESOURCE.0;
                if small {
                    bind |= D3D11_BIND_RENDER_TARGET.0;
                }
                device.CreateTexture2D(
                    &D3D11_TEXTURE2D_DESC {
                        Width: width,
                        Height: height,
                        MipLevels: if small { 0 } else { 1 },
                        ArraySize: 1,
                        Format: format,
                        SampleDesc: DXGI_SAMPLE_DESC {
                            Count: 1,
                            Quality: 0,
                        },
                        Usage: D3D11_USAGE_DEFAULT,
                        BindFlags: bind as u32,
                        CPUAccessFlags: 0,
                        MiscFlags: if small {
                            D3D11_RESOURCE_MISC_GENERATE_MIPS.0 as u32
                        } else {
                            0
                        },
                    },
                    None,
                    Some(&mut made),
                )?;
                let made: ID3D11Texture2D = made.unwrap();
                context.UpdateSubresource(&made, 0, None, bytes.as_ptr() as _, width * each, 0);
                let mut view = None;
                device.CreateShaderResourceView(&made, None, Some(&mut view))?;
                if small {
                    context.GenerateMips(view.as_ref().unwrap());
                }
                Ok::<_, windows::core::Error>((made, view))
            };
            let (width, height, both) = cloud()?;
            let (_, bank) = map(width, height, DXGI_FORMAT_R8G8_UNORM, &both, 2)?;
            let (colours, shades) = map(256, 1, DXGI_FORMAT_R8G8B8A8_UNORM, &[0; 1024], 4)?;
            let (_, moon) = map(MOON, MOON, DXGI_FORMAT_R8G8B8A8_UNORM, &sky::moon(MOON), 4)?;
            let ink = Ink::new(&device.cast()?)?;
            Ok(Self {
                device,
                context,
                corners: corners.unwrap(),
                paint: paint.unwrap(),
                moment: moment.unwrap(),
                colours,
                maps: [bank, shades, moon],
                soft: soft.unwrap(),
                chain: None,
                ink,
                each: 1,
                slow,
            })
        }
    }

    /// From now on it paints into this window.
    pub fn onto(&mut self, window: HWND, width: u32, height: u32) -> Result<()> {
        unsafe {
            let dxgi: IDXGIDevice1 = self.device.cast()?;
            dxgi.SetMaximumFrameLatency(1)?;
            let factory: IDXGIFactory2 = dxgi.GetAdapter()?.GetParent()?;
            let chain = factory.CreateSwapChainForHwnd(
                &self.device,
                window,
                &DXGI_SWAP_CHAIN_DESC1 {
                    Width: width,
                    Height: height,
                    Format: FORMAT,
                    SampleDesc: DXGI_SAMPLE_DESC {
                        Count: 1,
                        Quality: 0,
                    },
                    BufferUsage: DXGI_USAGE_RENDER_TARGET_OUTPUT,
                    BufferCount: 2,
                    Scaling: DXGI_SCALING_STRETCH,
                    SwapEffect: DXGI_SWAP_EFFECT_FLIP_DISCARD,
                    ..Default::default()
                },
                None,
                None,
            )?;
            factory.MakeWindowAssociation(window, DXGI_MWA_NO_ALT_ENTER)?;
            self.chain = Some(chain);
            let screen = GetDC(Some(window));
            let rate = GetDeviceCaps(Some(screen), VREFRESH).max(30) as u32;
            ReleaseDC(Some(window), screen);
            let wanted = if self.slow { 20 } else { 60 };
            self.each = ((rate + wanted / 3) / wanted).clamp(1, 4);
            Ok(())
        }
    }

    pub fn resize(&self, width: u32, height: u32) -> Result<()> {
        self.ink.rest();
        let Some(chain) = &self.chain else {
            return Ok(());
        };
        let same = DXGI_SWAP_CHAIN_FLAG(0);
        unsafe { chain.ResizeBuffers(0, width.max(1), height.max(1), DXGI_FORMAT_UNKNOWN, same) }
    }

    /// Paints one picture and shows it. False when the window cannot be seen just now.
    pub fn show(&self, view: &View) -> Result<bool> {
        let Some(chain) = &self.chain else {
            return Ok(false);
        };
        unsafe {
            self.draw(&chain.GetBuffer(0)?, view)?;
            let shown = chain.Present(self.each, DXGI_PRESENT(0));
            shown.ok()?;
            Ok(shown != DXGI_STATUS_OCCLUDED)
        }
    }

    fn draw(&self, page: &ID3D11Texture2D, view: &View) -> Result<()> {
        let sky = sky::at(view.dawn, view.dark_windows);
        let tall = HORIZON * 0.74;
        let wide = tall * 2.0;
        let shown = wide * view.scale;
        // The cloud comes in a little as the light does.
        let left = WIDTH - wide + 70.0 - 14.0 * view.dawn;
        let moment = Moment {
            size: [WIDTH, HEIGHT],
            scale: view.scale,
            horizon: HORIZON,
            time: view.time,
            wind: view.wind,
            stars: sky.stars,
            moon: sky.moon,
            sky: sky.sky,
            glow: sky.glow,
            bank: [left, HORIZON - tall, wide, tall],
            moon_at: [
                WIDTH * 0.655,
                112.0 + 46.0 * view.dawn,
                26.0,
                (1440.0 / shown).log2().max(0.0),
            ],
            light: view.light,
            rings: view.rings,
        };
        unsafe {
            let c = &self.context;
            let bytes = &raw const moment as _;
            c.UpdateSubresource(&self.moment, 0, None, bytes, 0, 0);
            c.UpdateSubresource(&self.colours, 0, None, sky.cloud.as_ptr() as _, 1024, 0);
            let mut target = None;
            self.device
                .CreateRenderTargetView(page, None, Some(&mut target))?;
            let mut about = D3D11_TEXTURE2D_DESC::default();
            page.GetDesc(&mut about);
            c.OMSetRenderTargets(Some(&[target]), None);
            c.RSSetViewports(Some(&[D3D11_VIEWPORT {
                Width: about.Width as f32,
                Height: about.Height as f32,
                MaxDepth: 1.0,
                ..Default::default()
            }]));
            c.IASetPrimitiveTopology(D3D_PRIMITIVE_TOPOLOGY_TRIANGLELIST);
            c.VSSetShader(&self.corners, None);
            c.PSSetShader(&self.paint, None);
            c.PSSetConstantBuffers(0, Some(&[Some(self.moment.clone())]));
            c.PSSetShaderResources(0, Some(&self.maps));
            c.PSSetSamplers(0, Some(&[Some(self.soft.clone())]));
            c.Draw(3, 0);
            c.OMSetRenderTargets(None, None);
        }
        self.ink.draw(&page.cast()?, view)
    }
}

/// Paints a moment to a file, to look at.
#[cfg(feature = "pictures")]
pub fn picture(view: &View, path: &str) -> Result<()> {
    use windows::{
        Win32::{Foundation::GENERIC_WRITE, System::Com::StructuredStorage::IPropertyBag2},
        core::HSTRING,
    };
    let sea = Sea::new()?;
    let (width, height) = (
        (WIDTH * view.scale).round() as u32,
        (HEIGHT * view.scale).round() as u32,
    );
    let mut about = D3D11_TEXTURE2D_DESC {
        Width: width,
        Height: height,
        MipLevels: 1,
        ArraySize: 1,
        Format: FORMAT,
        SampleDesc: DXGI_SAMPLE_DESC {
            Count: 1,
            Quality: 0,
        },
        Usage: D3D11_USAGE_DEFAULT,
        BindFlags: D3D11_BIND_RENDER_TARGET.0 as u32,
        ..Default::default()
    };
    unsafe {
        let (mut page, mut copy) = (None, None);
        sea.device.CreateTexture2D(&about, None, Some(&mut page))?;
        let page: ID3D11Texture2D = page.unwrap();
        sea.draw(&page, view)?;
        about.Usage = D3D11_USAGE_STAGING;
        about.BindFlags = 0;
        about.CPUAccessFlags = D3D11_CPU_ACCESS_READ.0 as u32;
        sea.device.CreateTexture2D(&about, None, Some(&mut copy))?;
        let copy: ID3D11Texture2D = copy.unwrap();
        sea.context.CopyResource(&copy, &page);
        let mut held = D3D11_MAPPED_SUBRESOURCE::default();
        sea.context
            .Map(&copy, 0, D3D11_MAP_READ, 0, Some(&mut held))?;
        let size = (held.RowPitch * height) as usize;
        let bytes = std::slice::from_raw_parts(held.pData as *const u8, size);
        let pictures: IWICImagingFactory =
            CoCreateInstance(&CLSID_WICImagingFactory, None, CLSCTX_INPROC_SERVER)?;
        let stream = pictures.CreateStream()?;
        stream.InitializeFromFilename(&HSTRING::from(path), GENERIC_WRITE.0)?;
        let file = pictures.CreateEncoder(&GUID_ContainerFormatPng, std::ptr::null())?;
        file.Initialize(&stream, WICBitmapEncoderNoCache)?;
        let mut frame = None;
        file.CreateNewFrame(&mut frame, std::ptr::null_mut())?;
        let frame = frame.unwrap();
        frame.Initialize(None::<&IPropertyBag2>)?;
        frame.SetSize(width, height)?;
        let mut format = GUID_WICPixelFormat32bppBGR;
        frame.SetPixelFormat(&mut format)?;
        let map = pictures.CreateBitmapFromMemory(
            width,
            height,
            &GUID_WICPixelFormat32bppBGR,
            held.RowPitch,
            bytes,
        )?;
        let map = WICConvertBitmapSource(&format, &map)?;
        frame.WriteSource(&map, std::ptr::null())?;
        frame.Commit()?;
        file.Commit()
    }
}
