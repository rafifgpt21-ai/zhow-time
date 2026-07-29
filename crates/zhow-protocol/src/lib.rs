//! Versioned messages and bounded framing for shell-to-engine communication.

use prost::Message;
use thiserror::Error;
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt};
use uuid::Uuid;

pub mod v1 {
    include!(concat!(env!("OUT_DIR"), "/zhow.v1.rs"));
}

pub const PROTOCOL_VERSION: u32 = 1;
pub const MAX_FRAME_BYTES: usize = 1024 * 1024;

pub fn envelope(payload: v1::envelope::Payload) -> v1::Envelope {
    v1::Envelope {
        protocol_version: PROTOCOL_VERSION,
        message_id: Uuid::new_v4().to_string(),
        payload: Some(payload),
    }
}

pub async fn write_envelope<W>(writer: &mut W, message: &v1::Envelope) -> Result<(), ProtocolError>
where
    W: AsyncWrite + Unpin,
{
    let payload = message.encode_to_vec();
    if payload.len() > MAX_FRAME_BYTES {
        return Err(ProtocolError::FrameTooLarge(payload.len()));
    }

    writer.write_u32(payload.len() as u32).await?;
    writer.write_all(&payload).await?;
    writer.flush().await?;
    Ok(())
}

pub async fn read_envelope<R>(reader: &mut R) -> Result<v1::Envelope, ProtocolError>
where
    R: AsyncRead + Unpin,
{
    let length = reader.read_u32().await? as usize;
    if length > MAX_FRAME_BYTES {
        return Err(ProtocolError::FrameTooLarge(length));
    }

    let mut payload = vec![0_u8; length];
    reader.read_exact(&mut payload).await?;
    let message = v1::Envelope::decode(payload.as_slice())?;

    if message.protocol_version != PROTOCOL_VERSION {
        return Err(ProtocolError::UnsupportedVersion(message.protocol_version));
    }

    Ok(message)
}

#[derive(Debug, Error)]
pub enum ProtocolError {
    #[error("I/O failure: {0}")]
    Io(#[from] std::io::Error),
    #[error("invalid protocol buffer: {0}")]
    Decode(#[from] prost::DecodeError),
    #[error("frame is too large: {0} bytes")]
    FrameTooLarge(usize),
    #[error("unsupported protocol version {0}")]
    UnsupportedVersion(u32),
}

#[cfg(test)]
mod tests {
    use super::*;
    use v1::envelope::Payload;

    #[tokio::test]
    async fn framed_envelope_round_trips() {
        let message = envelope(Payload::Heartbeat(v1::Heartbeat {
            client_monotonic_ms: 42,
        }));
        let (mut client, mut server) = tokio::io::duplex(4096);

        let send = tokio::spawn(async move { write_envelope(&mut client, &message).await });
        let received = read_envelope(&mut server).await.expect("valid message");
        send.await.expect("task completes").expect("message writes");

        assert!(matches!(
            received.payload,
            Some(Payload::Heartbeat(v1::Heartbeat {
                client_monotonic_ms: 42
            }))
        ));
    }
}

