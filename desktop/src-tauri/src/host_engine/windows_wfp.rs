//! WFP loopback block for the Windows sandbox account (#642).
//!
//! Adapted from OpenAI Codex `codex-rs/windows-sandbox-rs/src/wfp.rs` and `wfp/filter_specs.rs`
//! (Apache-2.0; see THIRD_PARTY_NOTICES.md), reduced to the loopback-port filter this product
//! needs. The filters are scoped to the TurnoSandbox account and to 127.0.0.1/::1, so the person's
//! own apps keep working. They are installed by the elevated setup, because WFP requires admin.

use std::ffi::OsStr;
use std::mem::zeroed;
use std::os::windows::ffi::OsStrExt;
use std::ptr::{null, null_mut};

use windows_sys::core::GUID;
use windows_sys::Win32::Foundation::{
    LocalFree, FWP_E_ALREADY_EXISTS, FWP_E_FILTER_NOT_FOUND, FWP_E_NOT_FOUND,
    FWP_E_PROVIDER_NOT_FOUND, FWP_E_SUBLAYER_NOT_FOUND, HANDLE, HLOCAL,
};
use windows_sys::Win32::NetworkManagement::WindowsFilteringPlatform::{
    FwpmEngineClose0, FwpmEngineOpen0, FwpmFilterAdd0, FwpmFilterDeleteByKey0, FwpmProviderAdd0,
    FwpmProviderDeleteByKey0, FwpmSubLayerAdd0, FwpmSubLayerDeleteByKey0, FwpmTransactionAbort0,
    FwpmTransactionBegin0, FwpmTransactionCommit0, FWPM_ACTION0, FWPM_ACTION0_0,
    FWPM_CONDITION_ALE_USER_ID, FWPM_CONDITION_FLAGS, FWPM_CONDITION_IP_REMOTE_PORT,
    FWPM_DISPLAY_DATA0, FWPM_FILTER0, FWPM_FILTER0_0, FWPM_FILTER_CONDITION0,
    FWPM_FILTER_FLAG_PERSISTENT, FWPM_LAYER_ALE_AUTH_CONNECT_V4, FWPM_LAYER_ALE_AUTH_CONNECT_V6,
    FWPM_PROVIDER0, FWPM_PROVIDER_FLAG_PERSISTENT, FWPM_SESSION0, FWPM_SUBLAYER0,
    FWPM_SUBLAYER_FLAG_PERSISTENT, FWP_ACTION_BLOCK, FWP_ACTRL_MATCH_FILTER, FWP_BYTE_BLOB,
    FWP_CONDITION_FLAG_IS_LOOPBACK, FWP_CONDITION_VALUE0, FWP_CONDITION_VALUE0_0, FWP_EMPTY,
    FWP_MATCH_EQUAL, FWP_MATCH_FLAGS_ALL_SET, FWP_SECURITY_DESCRIPTOR_TYPE, FWP_UINT16, FWP_UINT32,
    FWP_VALUE0,
};
use windows_sys::Win32::Security::Authorization::{
    BuildExplicitAccessWithNameW, BuildSecurityDescriptorW, EXPLICIT_ACCESS_W, GRANT_ACCESS,
};
use windows_sys::Win32::Security::PSECURITY_DESCRIPTOR;
use windows_sys::Win32::System::Rpc::RPC_C_AUTHN_DEFAULT;
use windows_sys::Win32::System::Threading::INFINITE;

const PROVIDER_KEY: GUID = GUID::from_u128(0x4f7a3c1e_9d42_4e71_9a3b_2d5c8e6f1a70);
const SUBLAYER_KEY: GUID = GUID::from_u128(0x7b2d6e4a_1c93_4f58_8e21_6a9d0b3c5f42);
const SESSION_NAME: &str = "Turno Windows Sandbox WFP";
const PROVIDER_NAME: &str = "Turno Windows Sandbox WFP";
const PROVIDER_DESCRIPTION: &str = "Persistent WFP provider for Turno's Windows sandbox";
const SUBLAYER_NAME: &str = "Turno Windows Sandbox WFP";
const SUBLAYER_DESCRIPTION: &str = "Persistent WFP sublayer for Turno's Windows sandbox";

/// Install the persistent loopback filters for `account` on every port.
pub fn install(account: &str, ports: &[u16]) -> Result<(), String> {
    let engine = Engine::open(INFINITE)?;
    let mut transaction = engine.begin()?;
    ensure_provider(engine.handle)?;
    ensure_sublayer(engine.handle)?;
    let user = UserMatch::for_account(account)?;
    for port in ports {
        for v6 in [false, true] {
            let key = filter_key(*port, v6);
            delete_filter(engine.handle, &key)?;
            add_filter(engine.handle, *port, v6, &key, &user)?;
        }
    }
    transaction.commit()
}

/// Remove the filters for these ports. The provider and sublayer are removed only by uninstall.
pub fn remove(ports: &[u16]) -> Result<(), String> {
    let engine = match Engine::open(1_000) {
        Ok(engine) => engine,
        Err(_) => return Ok(()),
    };
    let mut transaction = engine.begin()?;
    for port in ports {
        for v6 in [false, true] {
            delete_filter(engine.handle, &filter_key(*port, v6))?;
        }
    }
    transaction.commit()
}

/// Uninstall: remove every filter known for these ports, then the provider and sublayer.
pub fn remove_all(ports: &[u16]) -> Result<(), String> {
    remove(ports)?;
    let engine = Engine::open(1_000)?;
    let mut transaction = engine.begin()?;
    for (result, operation, missing) in [
        (
            unsafe { FwpmSubLayerDeleteByKey0(engine.handle, &SUBLAYER_KEY) },
            "FwpmSubLayerDeleteByKey0",
            FWP_E_SUBLAYER_NOT_FOUND as u32,
        ),
        (
            unsafe { FwpmProviderDeleteByKey0(engine.handle, &PROVIDER_KEY) },
            "FwpmProviderDeleteByKey0",
            FWP_E_PROVIDER_NOT_FOUND as u32,
        ),
    ] {
        ensure_or(result, operation, &[missing, FWP_E_NOT_FOUND as u32])?;
    }
    transaction.commit()
}

struct Engine {
    handle: HANDLE,
}

impl Engine {
    fn open(wait_ms: u32) -> Result<Self, String> {
        let name = wide(SESSION_NAME);
        let mut session: FWPM_SESSION0 = unsafe { zeroed() };
        session.displayData = FWPM_DISPLAY_DATA0 {
            name: name.as_ptr() as *mut _,
            description: null_mut(),
        };
        session.txnWaitTimeoutInMSec = wait_ms;
        let mut handle = null_mut();
        let result = unsafe {
            FwpmEngineOpen0(
                null(),
                RPC_C_AUTHN_DEFAULT as u32,
                null(),
                &session,
                &mut handle,
            )
        };
        ensure(result, "FwpmEngineOpen0")?;
        Ok(Self { handle })
    }

    fn begin(&self) -> Result<Transaction<'_>, String> {
        ensure(
            unsafe { FwpmTransactionBegin0(self.handle, 0) },
            "FwpmTransactionBegin0",
        )?;
        Ok(Transaction {
            engine: self,
            committed: false,
        })
    }
}

impl Drop for Engine {
    fn drop(&mut self) {
        unsafe { FwpmEngineClose0(self.handle) };
    }
}

struct Transaction<'a> {
    engine: &'a Engine,
    committed: bool,
}

impl Transaction<'_> {
    fn commit(&mut self) -> Result<(), String> {
        ensure(
            unsafe { FwpmTransactionCommit0(self.engine.handle) },
            "FwpmTransactionCommit0",
        )?;
        self.committed = true;
        Ok(())
    }
}

impl Drop for Transaction<'_> {
    fn drop(&mut self) {
        if !self.committed {
            unsafe { FwpmTransactionAbort0(self.engine.handle) };
        }
    }
}

struct UserMatch {
    descriptor: PSECURITY_DESCRIPTOR,
    blob: FWP_BYTE_BLOB,
}

impl UserMatch {
    fn for_account(account: &str) -> Result<Self, String> {
        let name = wide(account);
        let mut access: EXPLICIT_ACCESS_W = unsafe { zeroed() };
        unsafe {
            BuildExplicitAccessWithNameW(
                &mut access,
                name.as_ptr(),
                FWP_ACTRL_MATCH_FILTER,
                GRANT_ACCESS,
                0,
            );
        }
        let mut descriptor: PSECURITY_DESCRIPTOR = null_mut();
        let mut length = 0u32;
        ensure(
            unsafe {
                BuildSecurityDescriptorW(
                    null(),
                    null(),
                    1,
                    &access,
                    0,
                    null(),
                    null_mut(),
                    &mut length,
                    &mut descriptor,
                )
            },
            "BuildSecurityDescriptorW",
        )?;
        Ok(Self {
            descriptor,
            blob: FWP_BYTE_BLOB {
                size: length,
                data: descriptor as *mut u8,
            },
        })
    }
}

impl Drop for UserMatch {
    fn drop(&mut self) {
        if !self.descriptor.is_null() {
            unsafe { LocalFree(self.descriptor as HLOCAL) };
        }
    }
}

fn ensure_provider(engine: HANDLE) -> Result<(), String> {
    let name = wide(PROVIDER_NAME);
    let description = wide(PROVIDER_DESCRIPTION);
    let provider = FWPM_PROVIDER0 {
        providerKey: PROVIDER_KEY,
        displayData: FWPM_DISPLAY_DATA0 {
            name: name.as_ptr() as *mut _,
            description: description.as_ptr() as *mut _,
        },
        flags: FWPM_PROVIDER_FLAG_PERSISTENT,
        providerData: empty_blob(),
        serviceName: null_mut(),
    };
    ensure_or(
        unsafe { FwpmProviderAdd0(engine, &provider, null_mut()) },
        "FwpmProviderAdd0",
        &[FWP_E_ALREADY_EXISTS as u32],
    )
}

fn ensure_sublayer(engine: HANDLE) -> Result<(), String> {
    let name = wide(SUBLAYER_NAME);
    let description = wide(SUBLAYER_DESCRIPTION);
    let provider = PROVIDER_KEY;
    let sublayer = FWPM_SUBLAYER0 {
        subLayerKey: SUBLAYER_KEY,
        displayData: FWPM_DISPLAY_DATA0 {
            name: name.as_ptr() as *mut _,
            description: description.as_ptr() as *mut _,
        },
        flags: FWPM_SUBLAYER_FLAG_PERSISTENT,
        providerKey: &provider as *const _ as *mut _,
        providerData: empty_blob(),
        weight: 0x8000,
    };
    ensure_or(
        unsafe { FwpmSubLayerAdd0(engine, &sublayer, null_mut()) },
        "FwpmSubLayerAdd0",
        &[FWP_E_ALREADY_EXISTS as u32],
    )
}

fn add_filter(
    engine: HANDLE,
    port: u16,
    v6: bool,
    key: &GUID,
    user: &UserMatch,
) -> Result<(), String> {
    let name = wide(&format!(
        "turno-loopback-{port}-{}",
        if v6 { "v6" } else { "v4" }
    ));
    let description = wide("Block TurnoSandbox from the Turno/WAHA/Postgres loopback ports");
    let mut conditions = vec![
        FWPM_FILTER_CONDITION0 {
            fieldKey: FWPM_CONDITION_ALE_USER_ID,
            matchType: FWP_MATCH_EQUAL,
            conditionValue: FWP_CONDITION_VALUE0 {
                r#type: FWP_SECURITY_DESCRIPTOR_TYPE,
                Anonymous: FWP_CONDITION_VALUE0_0 {
                    sd: &user.blob as *const _ as *mut _,
                },
            },
        },
        FWPM_FILTER_CONDITION0 {
            fieldKey: FWPM_CONDITION_FLAGS,
            matchType: FWP_MATCH_FLAGS_ALL_SET,
            conditionValue: FWP_CONDITION_VALUE0 {
                r#type: FWP_UINT32,
                Anonymous: FWP_CONDITION_VALUE0_0 {
                    uint32: FWP_CONDITION_FLAG_IS_LOOPBACK,
                },
            },
        },
        FWPM_FILTER_CONDITION0 {
            fieldKey: FWPM_CONDITION_IP_REMOTE_PORT,
            matchType: FWP_MATCH_EQUAL,
            conditionValue: FWP_CONDITION_VALUE0 {
                r#type: FWP_UINT16,
                Anonymous: FWP_CONDITION_VALUE0_0 { uint16: port },
            },
        },
    ];
    let filter = FWPM_FILTER0 {
        filterKey: *key,
        displayData: FWPM_DISPLAY_DATA0 {
            name: name.as_ptr() as *mut _,
            description: description.as_ptr() as *mut _,
        },
        flags: FWPM_FILTER_FLAG_PERSISTENT,
        providerKey: &PROVIDER_KEY as *const _ as *mut _,
        providerData: empty_blob(),
        layerKey: if v6 {
            FWPM_LAYER_ALE_AUTH_CONNECT_V6
        } else {
            FWPM_LAYER_ALE_AUTH_CONNECT_V4
        },
        subLayerKey: SUBLAYER_KEY,
        weight: empty_value(),
        numFilterConditions: conditions.len() as u32,
        filterCondition: conditions.as_mut_ptr(),
        action: FWPM_ACTION0 {
            r#type: FWP_ACTION_BLOCK,
            Anonymous: FWPM_ACTION0_0 {
                filterType: GUID::from_u128(0),
            },
        },
        Anonymous: FWPM_FILTER0_0 { rawContext: 0 },
        reserved: null_mut(),
        filterId: 0,
        effectiveWeight: empty_value(),
    };
    ensure(
        unsafe { FwpmFilterAdd0(engine, &filter, null_mut(), null_mut()) },
        "FwpmFilterAdd0",
    )
}

fn delete_filter(engine: HANDLE, key: &GUID) -> Result<(), String> {
    ensure_or(
        unsafe { FwpmFilterDeleteByKey0(engine, key) },
        "FwpmFilterDeleteByKey0",
        &[FWP_E_FILTER_NOT_FOUND as u32, FWP_E_NOT_FOUND as u32],
    )
}

fn filter_key(port: u16, v6: bool) -> GUID {
    let family = if v6 { 1u128 } else { 0u128 };
    GUID::from_u128(0x9a1e5c3d_4b72_4f60_8d11_2c7b6e9f0a30 ^ (port as u128) ^ (family << 64))
}

fn empty_value() -> FWP_VALUE0 {
    FWP_VALUE0 {
        r#type: FWP_EMPTY,
        Anonymous: unsafe { zeroed() },
    }
}

fn empty_blob() -> FWP_BYTE_BLOB {
    FWP_BYTE_BLOB {
        size: 0,
        data: null_mut(),
    }
}

fn wide(value: &str) -> Vec<u16> {
    OsStr::new(value)
        .encode_wide()
        .chain(std::iter::once(0))
        .collect()
}

fn ensure(result: u32, operation: &str) -> Result<(), String> {
    ensure_or(result, operation, &[])
}

fn ensure_or(result: u32, operation: &str, allowed: &[u32]) -> Result<(), String> {
    if result == 0 || allowed.contains(&result) {
        Ok(())
    } else {
        Err(format!("{operation} failed: 0x{result:08X}"))
    }
}
